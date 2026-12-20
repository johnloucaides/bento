// Host-mounted catalog client. No document payloads, filesystem paths,
// credentials, network endpoints, or editor channels enter this renderer.
export interface WorkspaceEntry {
  id: string; revision: string; title: string; canEdit: boolean
  availability: 'local' | 'remote' | 'synthetic'
  format?: 'bento/slides' | 'bento/type'
}
export interface LibraryProvider {
  list(request: { query: string; cursor: string | null; limit: number }): Promise<{
    entries: WorkspaceEntry[]; next: string | null
  }>
  // Host must reauthorize and start a fresh isolated editor compartment.
  // Acknowledgment is launch acceptance, not a verified decrypt or open.
  launch(request: { id: string; revision: string; mode: 'view' | 'edit' }): Promise<'accepted' | 'denied' | 'stale'>
}
export type LibraryState = 'idle' | 'loading' | 'ready' | 'error' | 'launching' | 'accepted' | 'denied' | 'stale' | 'closed'
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
function entry(v: WorkspaceEntry): WorkspaceEntry {
  if (!v || !id(v.id) || !id(v.revision) || typeof v.title !== 'string' || v.title.length > 512 ||
      (v.format !== undefined && v.format !== 'bento/slides' && v.format !== 'bento/type') ||
      typeof v.canEdit !== 'boolean' || !['local', 'remote', 'synthetic'].includes(v.availability)) throw Error('invalid descriptor')
  return { id: v.id, revision: v.revision, title: v.title, canEdit: v.canEdit, availability: v.availability, ...(v.format === undefined ? {} : {format:v.format}) }
}
export function createProtectedLibrary(provider: LibraryProvider, notify: () => void = () => {}) {
  let state: LibraryState = 'idle', query = '', cursor: string | null = null
  let rows: WorkspaceEntry[] = [], generation = 0, closed = false, launching = false
  const pageSize = 50, maxRows = 500
  const view = () => ({ state, query, entries: rows.map(r => ({ ...r })), more: cursor !== null && rows.length < maxRows })
  const report = (s: LibraryState) => { state = s; notify() }
  async function load(append: boolean) {
    if (closed || launching || (append && (state === 'loading' || cursor === null || rows.length >= maxRows))) return
    const g = ++generation, previous = append ? cursor : null
    if (!append) { rows = []; cursor = null }
    report('loading')
    try {
      const limit = Math.min(pageSize, maxRows - rows.length)
      const p = await provider.list({ query, cursor: previous, limit })
      if (closed || g !== generation) return
      if (!p || !Array.isArray(p.entries) || p.entries.length > limit ||
          (p.next !== null && (typeof p.next !== 'string' || !p.next || p.next.length > 512 || p.next === previous || p.entries.length === 0))) throw Error('invalid page')
      const next = p.entries.map(entry), seen = new Set(rows.map(r => r.id))
      for (const r of next) { if (seen.has(r.id)) throw Error('duplicate workspace'); seen.add(r.id) }
      rows = [...rows, ...next]; cursor = p.next; report('ready')
    } catch { if (!closed && g === generation) { rows = []; cursor = null; report('error') } }
  }
  async function search(value: string) {
    if (closed || launching) return
    if (typeof value !== 'string' || value.length > 256) { generation++; rows = []; cursor = null; report('error'); return }
    query = value; await load(false)
  }
  async function launch(workspace: string, mode: 'view' | 'edit') {
    if (closed || launching || state === 'loading') return
    const row = rows.find(r => r.id === workspace)
    if (!row || !['view', 'edit'].includes(mode) || (mode === 'edit' && !row.canEdit) || row.availability === 'remote') { report('denied'); return }
    launching = true; report('launching')
    try {
      const result = await provider.launch({ id: row.id, revision: row.revision, mode })
      if (closed) return
      if (!['accepted', 'denied', 'stale'].includes(result)) throw Error('invalid launch receipt')
      if (result === 'stale' || result === 'denied') { rows = []; cursor = null }
      report(result)
    } catch { if (!closed) { rows = []; cursor = null; report('error') } }
    finally { launching = false; if (!closed) notify() }
  }
  return { view, search, more: () => load(true), launch, close() { if (!closed) { closed = true; generation++; rows = []; cursor = null; query = ''; report('closed') } } }
}
