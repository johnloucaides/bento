// Protected-mode client contract. No file, browser storage, network, or legacy
// save API. The installed host supplies a scoped broker channel; this module
// does not authenticate it or enforce OS isolation. Not a shipped entry point.
export type ReviewIntent = {kind:'comment.create';blockId:string;from:number;to:number;text:string}|{kind:'comment.reply'|'comment.resolve';thread:string;text:string}|{kind:'change.propose';blockId:string;from:number;to:number;text:string}|{kind:'change.accept'|'change.reject';proposal:string}
export type ReviewRequest = ReviewIntent & {base:string;operation:string}
export type ReviewResult = {kind:'committed';revision:string;operation:string}|{kind:'conflict'|'denied'|'invalid'}
export interface WorkspaceChannel {
  review?(request:ReviewRequest):Promise<ReviewResult>
  listReview?():Promise<unknown>
  open(): Promise<{ revision: string; documentId: string; json: string; mode: 'view' | 'edit' }>
  commit(request: { base: string; operation: string; json: string }): Promise<
    { kind: 'committed'; revision: string; operation: string } | { kind: 'conflict' | 'denied' }
  >
  close(): Promise<void>
}
export interface DocumentModel {
  docId: string
  readonly?: boolean
}
export interface DocumentStore<D extends DocumentModel> {
  doc: D
  revision: number
  dirty: boolean
  readOnly: boolean
  setDirty(dirty: boolean): void
}
export type SaveState = 'saved' | 'dirty' | 'retry' | 'conflict' | 'denied' | 'closed'
const isID = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)

export async function openProtectedDocument<D extends DocumentModel, S extends DocumentStore<D>>(
  channel: WorkspaceChannel, decode: (json: string) => D, createStore: (doc: D) => S,
  newOperation: () => string, encode: (doc: D) => string,
) {
  try {
    const opened = await channel.open()
    if (!isID(opened.revision) || typeof opened.documentId !== 'string' || !opened.documentId ||
        typeof opened.json !== 'string' || !['view', 'edit'].includes(opened.mode)) throw new Error('invalid open receipt')
    const documentId = opened.documentId
    const doc = decode(opened.json)
    if (doc.docId !== documentId) throw new Error('document identity mismatch')
    let store = createStore(doc)
    const writable = opened.mode === 'edit' && !doc.readonly
    store.readOnly = !writable
    let head = opened.revision
    let state: SaveState = 'saved'
    let closed = false
    let pending: { base: string; operation: string; json: string; version: number } | undefined
    let running: Promise<SaveState> | undefined
    let reviewPending: ReviewRequest | undefined
    let reviewing = false
    let reviewReading = false
    const save = (): Promise<SaveState> => {
      if (closed) return Promise.resolve('closed')
      if (running) return running
      if (reviewPending || reviewing || reviewReading) return Promise.resolve('retry')
      if (!writable || store.readOnly || state === 'denied' || state === 'conflict') return Promise.resolve(state === 'conflict' ? state : 'denied')
      if (!pending && !store.dirty) return Promise.resolve('saved')
      running = (async (): Promise<SaveState> => {
        try {
          if (store.doc.docId !== documentId) throw new Error('document identity changed')
          if (!pending) {
            const operation = newOperation()
            if (!isID(operation)) throw new Error('invalid operation identifier')
            pending = { base: head, operation, json: encode(store.doc), version: store.revision }
          }
          const request = pending
          const result = await channel.commit({ base: request.base, operation: request.operation, json: request.json })
          if (closed) return 'closed'
          if (result.kind === 'conflict' || result.kind === 'denied') {
            state = result.kind
            if (state === 'denied') { pending = undefined; store.readOnly = true }
            return state
          }
          if (result.kind !== 'committed' || result.operation !== request.operation ||
              !isID(result.revision) || result.revision === request.base) throw new Error('invalid commit receipt')
          head = result.revision
          pending = undefined
          if (store.revision === request.version && store.doc.docId === documentId) store.setDirty(false)
          state = store.dirty ? 'dirty' : 'saved'
          return state
        } catch {
          if (closed) return 'closed'
          state = 'retry'
          return state
        }
      })().finally(() => { running = undefined })
      return running
    }
    // A review commit may modify content on acceptance. Only a clean, idle
    // controller can start one. Preserve exact request until receipt or
    // terminal outcome; no normal save may cross an uncertain review.
    const review = async (intent?: ReviewIntent):Promise<'saved'|'retry'|'conflict'|'denied'|'invalid'|'closed'> => {
      if(closed)return 'closed'
      if(!writable||store.readOnly||!channel.review)return 'denied'
      if(running||reviewing||reviewReading||pending||store.dirty||state==='conflict'||state==='denied')return 'invalid'
      if(reviewPending&&intent)return 'invalid'
      if(!reviewPending){
        if(!intent||state!=='saved')return 'invalid'
        const operation=newOperation()
        if(!isID(operation))return 'invalid'
        reviewPending={...intent,base:head,operation}
      }
      const request=reviewPending
      reviewing=true
      try{
        const result=await channel.review({...request})
        if(closed)return 'closed'
        if(result.kind==='conflict'||result.kind==='denied'||result.kind==='invalid'){
          reviewPending=undefined
          state=result.kind==='invalid'?'saved':result.kind
          // Denial may follow a durable commit with lost admission. Reopen
          // rather than permitting content writes on an uncertain head.
          if(result.kind==='denied')store.readOnly=true
          return result.kind
        }
        if(result.kind!=='committed'||result.operation!==request.operation||!isID(result.revision)||result.revision===request.base)throw Error('invalid review receipt')
        if(request.kind==='change.accept'){
          // The broker blocks ordinary saves until this scoped stream completes.
          // Never advance the local base without decoding the actual revision.
          const loaded=await channel.open()
          if(closed)return 'closed'
          if(loaded.revision!==result.revision||loaded.documentId!==documentId||loaded.mode!=='edit'||typeof loaded.json!=='string')throw Error('invalid acceptance reload')
          const next=decode(loaded.json)
          if(next.docId!==documentId||next.readonly)throw Error('invalid accepted document')
          const replacement=createStore(next)
          if(replacement.dirty||replacement.doc.docId!==documentId)throw Error('invalid replacement store')
          store.readOnly=true
          replacement.readOnly=false
          store=replacement
        }
        head=result.revision;reviewPending=undefined;state='saved';return 'saved'
      }catch{
        if(closed)return 'closed'
        state='retry';return 'retry'
      }finally{reviewing=false}
    }
    const listReview=async()=>{
      if(closed||running||reviewing||reviewReading||reviewPending||!channel.listReview)throw Error('review unavailable')
      reviewReading=true
      try{const result=await channel.listReview();if(closed)throw Error('closed');return result}
      finally{reviewReading=false}
    }
    return {
      get store(){return store}, save, review, listReview,
      reviewBlocked:()=>reviewing||reviewReading||!!reviewPending,
      reviewRetry:()=>!!reviewPending&&!reviewing,
      status: (): SaveState => state === 'saved' && store.dirty ? 'dirty' : state,
      revision: () => head,
      // Host must destroy the workspace compartment on close/revocation. This
      // drops only the controller's snapshot, not all JS heap copies.
      async close() { if (closed) return; closed = true; state = 'closed'; pending = undefined; reviewPending = undefined; store.readOnly = true; await channel.close() },
    }
  } catch (err) {
    try { await channel.close() } catch { /* preserve original open error */ }
    throw err
  }
}
