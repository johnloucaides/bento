import type { WorkspaceChannel } from './protected-document'
import type { LibraryProvider } from './protected-library'
import type { InspectorProvider } from './protected-inspector'

// Supplied by the installed native host. One transport per compartment scope.
// No URL, socket discovery, identity, key, or renderer-selected workspace here.
export type HostExchange = (request: { id: string; method: string; params: object }) => Promise<unknown>
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const freshID = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
function scopedRPC(exchange: HostExchange, newID: () => string) {
  let tail: Promise<unknown> = Promise.resolve(), closed = false
  function enqueue(method: string, params: object) {
    const work = tail.then(async () => {
      const requestID = newID()
      if (!id(requestID)) throw Error('invalid correlation id')
      const reply = await exchange({ id: requestID, method, params })
      if (!record(reply) || reply.id !== requestID || reply.error !== undefined || !('result' in reply)) throw Error('host request failed')
      return reply.result
    })
    tail = work.catch(() => {})
    return work
  }
  return {
    request(method: string, params: object) { if (closed) return Promise.reject(Error('channel closed')); return enqueue(method, params) },
    async close() { if (closed) return; closed = true; if (await enqueue('close', {}) !== 'closed') throw Error('host close failed') },
  }
}
export function workspaceChannel(exchange: HostExchange, newID = freshID): WorkspaceChannel {
  const rpc = scopedRPC(exchange, newID)
  return {
    async open() {
      const r = await rpc.request('open', {})
      if (!record(r) || !id(r.revision) || typeof r.documentId !== 'string' || typeof r.json !== 'string' || (r.mode !== 'view' && r.mode !== 'edit')) throw Error('invalid open receipt')
      return { revision: r.revision, documentId: r.documentId, json: r.json, mode: r.mode }
    },
    async commit(p) {
      const r = await rpc.request('commit', { base:p.base, operation:p.operation, json:p.json })
      if (!record(r)) throw Error('invalid commit receipt')
      if (r.kind === 'denied' || r.kind === 'conflict') return { kind:r.kind }
      if (r.kind !== 'committed' || !id(r.revision) || r.operation !== p.operation) throw Error('invalid commit receipt')
      return { kind:'committed', revision:r.revision, operation:p.operation }
    },
    close:rpc.close,
  }
}
export function libraryChannel(exchange: HostExchange, newID = freshID): LibraryProvider & { close(): Promise<void> } {
  const rpc = scopedRPC(exchange,newID)
  return {
    async list(p) { return await rpc.request('list',{ query:p.query,cursor:p.cursor,limit:p.limit }) as Awaited<ReturnType<LibraryProvider['list']>> },
    async launch(p) { const r=await rpc.request('launch',{ id:p.id,revision:p.revision,mode:p.mode }); if(r!=='accepted'&&r!=='denied'&&r!=='stale')throw Error('invalid launch receipt');return r },
    close:rpc.close,
  }
}
export function inspectorChannel(exchange: HostExchange, newID = freshID): InspectorProvider & { close(): Promise<void> } {
  const rpc = scopedRPC(exchange,newID)
  return {
    async list(p) { return await rpc.request('list',{ revision:p.revision,cursor:p.cursor,limit:p.limit }) as Awaited<ReturnType<InspectorProvider['list']>> },
    close:rpc.close,
  }
}
