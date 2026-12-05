// Initial offline version-control core. JSON only; no DOM, network, guest execution or Git wire protocol.
function canonical(value) {
  let nodes=0, chars=0; const seen=new Set();
  function encode(v,depth) {
    if(++nodes>200000||depth>64)throw Error('Snapshot structural limit exceeded');
    if(v===null||typeof v==='boolean')return JSON.stringify(v);
    if(typeof v==='string'){chars+=v.length;if(chars>64*1024*1024)throw Error('Snapshot size limit exceeded');return JSON.stringify(v);}
    if(typeof v==='number'&&Number.isFinite(v))return JSON.stringify(v);
    if(typeof v!=='object'||seen.has(v))throw Error('Expected acyclic JSON');
    seen.add(v);let out;
    if(Array.isArray(v)){if(Object.keys(v).length!==v.length)throw Error('Non-JSON array');out='['+Array.from({length:v.length},(_,i)=>{if(!Object.hasOwn(v,i))throw Error('Sparse array');return encode(v[i],depth+1)}).join(',')+']';}
    else {if(Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null)throw Error('Expected JSON object');out='{'+Object.keys(v).sort().map(k=>{if(['__proto__','constructor','prototype'].includes(k))throw Error('Unsafe key');chars+=k.length;return JSON.stringify(k)+':'+encode(v[k],depth+1)}).join(',')+'}';}
    seen.delete(v);return out;
  }
  const out=encode(value,0);if(out.length>64*1024*1024)throw Error('Snapshot size limit exceeded');return out;
}

function clone(v){return JSON.parse(canonical(v));}

function slot(o,k){return Object.hasOwn(o,k)?{present:true,value:o[k]}:{present:false};}

function eq(a,b){return canonical(a)===canonical(b);}

function record(s){return s.present&&s.value!==null&&typeof s.value==='object'&&!Array.isArray(s.value);}

function proposalChanges(base,target,source){
  const result=[];
  function walk(b,t,s,path){
    if(eq(b,s)||eq(t,s))return;
    if(record(b)&&record(t)&&record(s)){
      for(const k of [...new Set([...Object.keys(b.value),...Object.keys(t.value),...Object.keys(s.value)])].sort())walk(slot(b.value,k),slot(t.value,k),slot(s.value,k),[...path,k]);
    }else result.push({id:JSON.stringify(path),path,base:b,target:t,source:s,conflict:!eq(b,t)});
  }
  walk({present:true,value:clone(base)},{present:true,value:clone(target)},{present:true,value:clone(source)},[]);
  return result;
}

function applyReview(base,target,source,decisions){
  const changes=proposalChanges(base,target,source);
  if(!decisions||Object.getPrototypeOf(decisions)!==Object.prototype&&Object.getPrototypeOf(decisions)!==null)throw Error('Expected review decisions');
  const ids=new Set(changes.map(c=>c.id));
  for(const k of Object.keys(decisions))if(!ids.has(k))throw Error('Unknown review change');
  let result=clone(target);
  for(const c of changes){
    const d=Object.hasOwn(decisions,c.id)?decisions[c.id]:undefined;
    if(d!=='accept'&&d!=='reject')throw Error('Explicit decision required: '+c.id);
    if(d==='reject')continue;
    if(!c.path.length){result=clone(c.source.value);continue;}
    let p=result;for(const k of c.path.slice(0,-1))p=p[k];
    const k=c.path.at(-1);
    if(c.source.present)p[k]=clone(c.source.value);else delete p[k];
  }
  return result;
}

async function sha256(text){
  const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

function branchName(name){if(typeof name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(name)||name.includes('..')||name.endsWith('/')||name.includes('//')||['constructor','prototype'].includes(name))throw Error('Invalid branch name');return name;}

function makeRepository(digest=sha256,validate=()=>{}){
  const commits=new Map(),snapshots=new Map(),branches=new Map();
  const head=name=>{if(!branches.has(name))throw Error('Unknown branch');return branches.get(name);};
  const get=id=>{if(!commits.has(id))throw Error('Unknown commit');return commits.get(id);};
  const read=id=>clone(snapshots.get(get(id).snapshot));
  const ancestors=id=>{const set=new Set(),stack=[id];while(stack.length){const x=stack.pop();if(set.has(x))continue;set.add(x);stack.push(...get(x).parents);}return set;};
  const mergeBase=(a,b)=>{const aa=ancestors(a),common=[...ancestors(b)].filter(x=>aa.has(x));const best=common.filter(x=>!common.some(y=>y!==x&&ancestors(y).has(x)));if(best.length!==1)throw Error('No unique merge base');return best[0];};
  async function store(doc,parents,message){
    if(typeof message!=='string'||!message.trim()||message.length>2000)throw Error('Invalid commit message');
    const serialized=canonical(doc);validate(JSON.parse(serialized));const snapshot=await digest(serialized);
    const value={version:1,snapshot,parents:[...parents],message};
    const id=await digest(canonical(value));
    return {id,value,serialized};
  }
  // Stage all new objects until both optimistic-head and export-capacity checks
  // succeed. Failed operations cannot leave unreachable snapshots or commits.
  function archiveOf(cs,ss,bs){
    return {format:'bento/version-history',version:1,branches:Object.fromEntries(bs),commits:[...cs].map(([id,c])=>({id,...c})),snapshots:Object.fromEntries(ss)};
  }
  function ensurePortable(cs,ss,bs){
    if(cs.size>256||ss.size>256||bs.size>64)throw Error('History archive limit: save or start a new history before adding more revisions');
    // Reserve room for both envelope types and HTML's escaped JSON. This
    // also enforces canonical depth/node limits on the entire archive.
    try {
      const text=canonical({format:'bento/pull-request',version:1,source:'x'.repeat(80),head:'0'.repeat(64),active:'x'.repeat(80),history:archiveOf(cs,ss,bs)});
      if(new TextEncoder().encode(text.replace(/</g,'\\u003c')).length>64*1024*1024)throw Error('size');
    }catch(e){throw Error('History archive capacity exceeded: save or start a new history before adding more revisions',{cause:e});}
  }
  function publish(name,staged){
    const {id,value,serialized}=staged,snapshot=value.snapshot;
    if(snapshots.has(snapshot)&&canonical(snapshots.get(snapshot))!==serialized)throw Error('Snapshot hash collision');
    if(commits.has(id)&&!eq(commits.get(id),value))throw Error('Commit hash collision');
    const cs=new Map(commits),ss=new Map(snapshots),bs=new Map(branches);
    cs.set(id,value);ss.set(snapshot,JSON.parse(serialized));bs.set(name,id);
    ensurePortable(cs,ss,bs);
    snapshots.set(snapshot,ss.get(snapshot));commits.set(id,value);branches.set(name,id);
    return id;
  }
  async function init(doc,message='Initial snapshot'){
    if(branches.size)throw Error('Already initialized');
    const staged=await store(doc,[],message);
    if(branches.size)throw Error('Already initialized');
    return publish('main',staged);
  }
  function branch(name,from='main'){branchName(name);if(branches.has(name))throw Error('Branch already exists');if(branches.size>=64)throw Error('Branch limit');const id=head(from),bs=new Map(branches);bs.set(name,id);ensurePortable(commits,snapshots,bs);branches.set(name,id);return id;}
  async function commit(name,expected,doc,message){
    if(head(name)!==expected)throw Error('Stale branch head');
    const staged=await store(doc,[expected],message);
    if(head(name)!==expected)throw Error('Stale branch head');
    return publish(name,staged);
  }
  function review(target,source){
    if(target===source)throw Error('Cannot review a branch against itself');
    const targetHead=head(target),sourceHead=head(source),base=mergeBase(targetHead,sourceHead);
    return {target,source,targetHead,sourceHead,base,changes:proposalChanges(read(base),read(targetHead),read(sourceHead))};
  }
  async function merge(reviewed,decisions,message){
    const now=review(reviewed.target,reviewed.source);
    if(now.base!==reviewed.base||now.targetHead!==reviewed.targetHead||now.sourceHead!==reviewed.sourceHead)throw Error('Stale review');
    if(!now.changes.length)throw Error('No proposed changes');
    const merged=applyReview(read(now.base),read(now.targetHead),read(now.sourceHead),decisions);
    // A partial review records only the target parent, so rejected source changes
    // are not silently marked as merged for subsequent proposals.
    const allAccepted=now.changes.every(c=>decisions[c.id]==='accept');
    const staged=await store(merged,allAccepted?[now.targetHead,now.sourceHead]:[now.targetHead],message);
    if(head(now.target)!==now.targetHead||head(now.source)!==now.sourceHead)throw Error('Stale review');
    return publish(now.target,staged);
  }
  function exportArchive(){
    const reachable=new Set();for(const id of branches.values())for(const a of ancestors(id))reachable.add(a);
    const entries=[...commits].filter(([id])=>reachable.has(id));
    if(entries.length>256||branches.size>64)throw Error('History archive limit');
    const used=new Set(entries.map(([,c])=>c.snapshot));
    return clone({format:'bento/version-history',version:1,branches:Object.fromEntries(branches),commits:entries.map(([id,c])=>({id,...c})),snapshots:Object.fromEntries([...snapshots].filter(([id])=>used.has(id)))});
  }
  async function importArchive(input){
    if(branches.size||commits.size||snapshots.size)throw Error('Import requires an empty repository');
    const a=clone(input),nextCommits=new Map(),nextSnapshots=new Map(),nextBranches=new Map();
    const hash=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
    const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
    const keys=(v,expected)=>object(v)&&Object.keys(v).sort().join(',')===expected;
    if(!keys(a,'branches,commits,format,snapshots,version')||a.format!=='bento/version-history'||a.version!==1||!object(a.branches)||!object(a.snapshots)||!Array.isArray(a.commits))throw Error('Invalid history archive');
    if(a.commits.length<1||a.commits.length>256||Object.keys(a.branches).length>64||Object.keys(a.snapshots).length>256)throw Error('History archive limit');
    for(const [id,doc] of Object.entries(a.snapshots)){
      if(!hash(id)||await digest(canonical(doc))!==id)throw Error('Invalid snapshot digest');
      validate(clone(doc));nextSnapshots.set(id,doc);
    }
    let roots=0;const used=new Set();
    for(const item of a.commits){
      if(!keys(item,'id,message,parents,snapshot,version'))throw Error('Invalid commit fields');
      const {id,...value}=item;
      if(!hash(id)||nextCommits.has(id)||value.version!==1||!nextSnapshots.has(value.snapshot)||!Array.isArray(value.parents)||value.parents.length>2||new Set(value.parents).size!==value.parents.length||!value.parents.every(p=>nextCommits.has(p))||typeof value.message!=='string'||!value.message.trim()||value.message.length>2000||await digest(canonical(value))!==id)throw Error('Invalid commit or ancestry');
      if(!value.parents.length)roots++;
      used.add(value.snapshot);nextCommits.set(id,value);
    }
    if(roots!==1||used.size!==nextSnapshots.size)throw Error('Invalid history roots or unused snapshots');
    for(const [name,id] of Object.entries(a.branches)){branchName(name);if(!nextCommits.has(id))throw Error('Unknown branch head');nextBranches.set(name,id);}
    if(!nextBranches.has('main'))throw Error('Missing main branch');
    const reachable=new Set(),stack=[...nextBranches.values()];
    while(stack.length){const id=stack.pop();if(reachable.has(id))continue;reachable.add(id);stack.push(...nextCommits.get(id).parents);}
    if(reachable.size!==nextCommits.size)throw Error('Unreachable history');
    ensurePortable(nextCommits,nextSnapshots,nextBranches);
    if(branches.size||commits.size||snapshots.size)throw Error('Repository changed during import');
    for(const [k,v] of nextCommits)commits.set(k,v);
    for(const [k,v] of nextSnapshots)snapshots.set(k,v);
    for(const [k,v] of nextBranches)branches.set(k,v);
  }
  return {init,branch,commit,head,read,review,merge,exportArchive,importArchive,branches:()=>Object.fromEntries(branches),history:name=>[...ancestors(head(name))].map(id=>({id,...clone(get(id))}))};
}

export { canonical, proposalChanges, applyReview, makeRepository };
