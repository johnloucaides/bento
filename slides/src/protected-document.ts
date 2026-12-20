// Protected-mode client contract. No file, browser storage, network, or legacy
// save API. The installed host supplies a scoped broker channel; this module
// does not authenticate it or enforce OS isolation. Not a shipped entry point.
export interface WorkspaceChannel {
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
    const store = createStore(doc)
    const writable = opened.mode === 'edit' && !doc.readonly
    store.readOnly = !writable
    let head = opened.revision
    let state: SaveState = 'saved'
    let closed = false
    let pending: { base: string; operation: string; json: string; version: number } | undefined
    let running: Promise<SaveState> | undefined
    const save = (): Promise<SaveState> => {
      if (closed) return Promise.resolve('closed')
      if (running) return running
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
    return {
      store, save,
      status: (): SaveState => state === 'saved' && store.dirty ? 'dirty' : state,
      revision: () => head,
      // Host must destroy the workspace compartment on close/revocation. This
      // drops only the controller's snapshot, not all JS heap copies.
      async close() { if (closed) return; closed = true; state = 'closed'; pending = undefined; store.readOnly = true; await channel.close() },
    }
  } catch (err) {
    try { await channel.close() } catch { /* preserve original open error */ }
    throw err
  }
}
