// Host-side synthetic contract, not an authenticated security boundary.
import { randomUUID } from 'node:crypto';
const id = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x);
const deny = () => { throw new Error('not authorized'); };
const prefix = 'SYNTHETIC:';
function graph(rows) {
  if (!Array.isArray(rows) || rows.length > 1000) throw new Error('invalid graph');
  const ids = new Set();
  const result = rows.map(o => {
    if (!o || !id(o.id) || ids.has(o.id) || !id(o.type) ||
        !Number.isSafeInteger(o.size) || o.size < 0 || !Array.isArray(o.refs) ||
        o.refs.length > 1000 || !o.refs.every(id) ||
        Object.keys(o).some(k => !['id','type','size','refs'].includes(k))) throw new Error('invalid object');
    ids.add(o.id);
    return {id:o.id,type:o.type,size:o.size,refs:[...o.refs]};
  });
  if (result.some(o => o.refs.some(r => !ids.has(r)))) throw new Error('dangling reference');
  return result;
}
function encode(rows) {
  const bytes = Buffer.from(prefix + JSON.stringify(graph(rows)));
  if (bytes.length > 1024*1024) throw new Error('fixture too large');
  return bytes;
}
export function createBroker(store, entries) {
  const catalog = new Map(), revoked = new Set(), sessions = new Map();
  for (const e of entries) {
    if (!id(e.id) || catalog.has(e.id) || typeof e.title !== 'string' ||
        !['readers','writers','inspectors'].every(k => Array.isArray(e[k]))) throw new Error('invalid catalog');
    catalog.set(e.id,{title:e.title,readers:new Set(e.readers),writers:new Set(e.writers),inspectors:new Set(e.inspectors)});
  }
  const allowed = (actor,w,role) => !revoked.has(actor) && catalog.get(w)?.readers.has(actor) && catalog.get(w)[role].has(actor);
  function load(w,r) {
    const bytes = store.read(w,r).payload;
    if (bytes.length > 1024*1024) throw new Error('fixture too large');
    const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if (!text.startsWith(prefix)) throw new Error('invalid fixture');
    return graph(JSON.parse(text.slice(prefix.length)));
  }
  return Object.freeze({
    capabilities:Object.freeze({syntheticOnly:true,authentication:false,encryption:false,remote:false}),
    // Actor supplied by trusted test harness only; never accept from renderer.
    connect(actor) {
      if (revoked.has(actor)) deny();
      const owner = {};
      function session(h,role='readers') {
        const s=sessions.get(h);
        if (!s || s.owner!==owner || !allowed(actor,s.w,role)) deny();
        return s;
      }
      const status=s=>({revision:s.rev,pending:!!s.pending});
      return Object.freeze({
        list() { return [...catalog].filter(([w])=>allowed(actor,w,'readers')).map(([w,e])=>({id:w,title:e.title,revision:store.head(w)})); },
        open(w,r,mode='view') {
          if (!['view','edit'].includes(mode) || !allowed(actor,w,mode==='edit'?'writers':'readers')) deny();
          if (!id(r)) throw new Error('invalid revision');
          const rows=load(w,r), h=Object.freeze({});
          sessions.set(h,{owner,actor,w,rev:r,mode,rows,sid:randomUUID(),pending:null,done:new Map()});
          return h;
        },
        inspect(h) {
          const s=session(h,'inspectors');
          return {...status(s),objects:graph(s.pending?.rows ?? s.rows),integrity:'unverified',encryption:'not-implemented'};
        },
        stage(h,base,op,rows) {
          const s=session(h,'writers'); if (s.mode!=='edit') deny();
          if (!id(op) || base!==s.rev || s.done.has(op) || s.done.size>=256) throw new Error('invalid operation or base');
          const snapshot=graph(rows), bytes=encode(snapshot);
          if (s.pending && (s.pending.op!==op || !s.pending.bytes.equals(bytes))) throw new Error('pending operation conflict');
          s.pending={base,op,rows:snapshot,bytes}; return status(s);
        },
        commit(h,op) {
          const s=session(h,'writers'); if (s.mode!=='edit') deny();
          if (s.done.has(op)) return {...s.done.get(op)};
          const p=s.pending; if (!p || p.op!==op) throw new Error('no staged operation');
          const c=store.commit(s.w,p.base,s.sid+'_'+op,p.bytes);
          s.rev=c.revision; s.rows=p.rows; s.pending=null; s.done.set(op,{...c}); return {...c};
        },
        sync(h) {
          const s=session(h), head=store.head(s.w);
          if (head===s.rev) return {status:'unchanged',...status(s)};
          if (s.pending) return {status:'conflict',head,...status(s)};
          s.rows=load(s.w,head); s.rev=head; return {status:'updated',...status(s)};
        },
        discard(h) { const s=session(h,'writers'); if (s.mode!=='edit') deny(); s.pending=null; return status(s); },
        close(h) { session(h); sessions.delete(h); },
      });
    },
    revoke(actor) { revoked.add(actor); for (const [h,s] of sessions) if (s.actor===actor) sessions.delete(h); },
  });
}
