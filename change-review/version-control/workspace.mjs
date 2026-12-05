// Offline editor session controller. It never mutates the live editor or touches storage.
// Integration must establish collaboration isolation before applying a returned document.
import {canonical} from './core.mjs';
import {encodeDocument,makeBentoRepository} from './bento-model.mjs';
const same=(a,b)=>canonical(encodeDocument(a))===canonical(encodeDocument(b));
export function makeWorkspace(digest,validateNative){
  let repo=makeBentoRepository(digest,validateNative),active,opening=false;
  function ready(){if(!active)throw Error('Initialize or import a workspace first');}
  function dirty(doc){ready();return !same(doc,repo.read(repo.head(active)));}
  function clean(doc){if(dirty(doc))throw Error('Commit or explicitly discard working changes first');}
  async function init(doc,message){
    if(active||opening)throw Error('Workspace already initialized or opening');
    opening=true;try{await repo.init(doc,message);active='main';}finally{opening=false;}
  }
  function createBranch(name,doc){clean(doc);repo.branch(name,active);}
  function checkout(name,doc,{discard=false}={}){
    ready();if(!discard)clean(doc);
    const next=repo.read(repo.head(name));active=name;return next;
  }
  async function commit(doc,message){ready();const name=active;return repo.commit(name,repo.head(name),doc,message);}
  function review(source,doc){clean(doc);return repo.review(active,source);}
  async function merge(reviewed,decisions,doc,message){
    clean(doc);if(reviewed.target!==active)throw Error('Review target is not the active branch');
    const id=await repo.merge(reviewed,decisions,message);return repo.read(id);
  }
  async function restore(id,doc,message){
    clean(doc);if(!repo.history(active).some(c=>c.id===id))throw Error('Commit is not in active branch history');
    const prior=repo.read(id);const head=repo.head(active);await repo.commit(active,head,prior,message);return prior;
  }
  function exportWorkspace(doc){
    clean(doc);
    return {format:'bento/version-workspace',version:1,active,history:repo.exportArchive()};
  }
  async function importWorkspace(input,doc){
    if(active||opening)throw Error('Import requires a fresh workspace');
    const a=JSON.parse(canonical(input));
    if(!a||typeof a!=='object'||Object.keys(a).sort().join(',')!=='active,format,history,version'||a.format!=='bento/version-workspace'||a.version!==1||typeof a.active!=='string')throw Error('Invalid workspace archive');
    opening=true;try{
      const candidate=makeBentoRepository(digest,validateNative);await candidate.importArchive(a.history);
      if(!same(doc,candidate.read(candidate.head(a.active))))throw Error('Open the matching committed Bento HTML before importing its history');
      repo=candidate;active=a.active;
    }finally{opening=false;}
  }
  function exportProposal(source,doc){
    clean(doc);
    const full=repo.exportArchive(),head=repo.head(source);
    const reachable=new Set(),byId=new Map(full.commits.map(c=>[c.id,c])),stack=[head];
    while(stack.length){const id=stack.pop();if(reachable.has(id))continue;reachable.add(id);stack.push(...byId.get(id).parents);}
    const commits=full.commits.filter(c=>reachable.has(c.id));
    const used=new Set(commits.map(c=>c.snapshot));
    const history={...full,branches:{main:head},commits,snapshots:Object.fromEntries(Object.entries(full.snapshots).filter(([id])=>used.has(id)))};
    return {format:'bento/pull-request',version:1,source,head,history};
  }
  async function importProposal(input,name,doc){
    clean(doc);
    if(opening)throw Error('Workspace operation in progress');
    const activeBefore=active,local=repo.exportArchive();
    if(Object.hasOwn(local.branches,name))throw Error('Branch already exists');
    const a=JSON.parse(canonical(input));
    if(!a||typeof a!=='object'||Object.keys(a).sort().join(',')!=='format,head,history,source,version'||a.format!=='bento/pull-request'||a.version!==1||typeof a.source!=='string'||typeof a.head!=='string')throw Error('Invalid pull request bundle');
    opening=true;
    try{
      const incoming=makeBentoRepository(digest,validateNative);
      await incoming.importArchive(a.history);
      if(Object.keys(incoming.branches()).length!==1||incoming.head('main')!==a.head)throw Error('Invalid proposal head');
      const remote=incoming.exportArchive(),localIds=new Set(local.commits.map(c=>c.id));
      if(!localIds.has(remote.commits[0].id)||remote.commits[0].parents.length)throw Error('Proposal is unrelated to this document history');
      const combined={...local,branches:{...local.branches,[name]:a.head},commits:[...local.commits,...remote.commits.filter(c=>!localIds.has(c.id))],snapshots:{...local.snapshots,...remote.snapshots}};
      const candidate=makeBentoRepository(digest,validateNative);
      await candidate.importArchive(combined);
      if(active!==activeBefore||canonical(repo.exportArchive())!==canonical(local))throw Error('Workspace changed during import');
      repo=candidate;
      return {source:a.source,branch:name,head:a.head};
    }finally{opening=false;}
  }
  function reviewDocuments(reviewed,doc){
    clean(doc);
    if(reviewed.target!==active)throw Error('Review target is not the active branch');
    const now=repo.review(reviewed.target,reviewed.source);
    if(now.targetHead!==reviewed.targetHead||now.sourceHead!==reviewed.sourceHead||now.base!==reviewed.base)throw Error('Stale review');
    return {target:repo.read(now.targetHead),source:repo.read(now.sourceHead)};
  }
  return {init,createBranch,checkout,commit,review,merge,restore,dirty,exportWorkspace,importWorkspace,exportProposal,importProposal,reviewDocuments,
    active:()=>active,branches:()=>repo.branches(),history:()=>{ready();return repo.history(active);}};
}
