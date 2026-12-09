// Metadata-only diagnostics for one host-authorized workspace snapshot.
// The provider, not this renderer, enforces authorization and scopes references.
export interface ObjectInfo {
  id: string; type: string; bytes: number | null; refs: string[]
  residency: 'memory' | 'durable' | 'both' | 'unknown'
  encryption: 'workspace' | 'object' | 'unknown' | 'synthetic'
  state: 'committed' | 'pending' | 'unknown'
}
export interface InspectorProvider {
  list(request: { revision: string; cursor: string | null; limit: number }): Promise<
    { kind: 'page'; revision: string; snapshot: string; objects: ObjectInfo[]; next: string | null } |
    { kind: 'denied' | 'stale' }
  >
}
export type InspectorState = 'idle' | 'loading' | 'ready' | 'denied' | 'stale' | 'error' | 'closed'
const valid = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v)
const revisionID = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
function copy(o: ObjectInfo): ObjectInfo {
  if (!o || !valid(o.id) || !valid(o.type) || (o.bytes !== null && (!Number.isSafeInteger(o.bytes) || o.bytes < 0)) ||
      !Array.isArray(o.refs) || o.refs.length > 256 || !o.refs.every(valid) ||
      !['memory','durable','both','unknown'].includes(o.residency) ||
      !['workspace','object','unknown','synthetic'].includes(o.encryption) ||
      !['committed','pending','unknown'].includes(o.state)) throw Error('invalid object metadata')
  return { id:o.id, type:o.type, bytes:o.bytes, refs:[...o.refs], residency:o.residency, encryption:o.encryption, state:o.state }
}
export function createObjectInspector(provider: InspectorProvider, notify: () => void = () => {}) {
  let state: InspectorState = 'idle', revision = '', snapshot = '', cursor: string | null = null
  let rows: ObjectInfo[] = [], generation = 0, closed = false
  const cap = 1000, pageSize = 50
  const report = (s: InspectorState) => { state = s; notify() }
  const clear = () => { rows = []; cursor = null; snapshot = '' }
  const view = () => ({state, revision, snapshot, objects:rows.map(copy), more:cursor !== null && rows.length < cap, truncated:cursor !== null && rows.length >= cap})
  async function load(append: boolean) {
    if (closed || (append && (state !== 'ready' || cursor === null || rows.length >= cap))) return
    const g = ++generation, previous = append ? cursor : null
    if (!append) clear()
    report('loading')
    try {
      const limit = Math.min(pageSize, cap - rows.length)
      const p = await provider.list({revision, cursor:previous, limit})
      if (closed || g !== generation) return
      if (p.kind === 'denied' || p.kind === 'stale') { clear(); report(p.kind); return }
      if (p.kind !== 'page' || p.revision !== revision || !valid(p.snapshot) || (append && p.snapshot !== snapshot)) { clear(); report('stale'); return }
      if (!Array.isArray(p.objects) || p.objects.length > limit || (p.next !== null && (!valid(p.next) || p.next === previous || !p.objects.length))) throw Error('invalid page')
      const seen = new Set(rows.map(o=>o.id)), next = p.objects.map(copy)
      for (const o of next) { if (seen.has(o.id)) throw Error('duplicate object'); seen.add(o.id) }
      rows = [...rows,...next]; cursor=p.next; snapshot=p.snapshot; report('ready')
    } catch { if (!closed && g === generation) { clear(); report('error') } }
  }
  async function refresh(r: string) {
    if (closed) return
    if (!revisionID(r)) { generation++; clear(); revision=''; report('error'); return }
    revision=r; await load(false)
  }
  // Only resolve references already present in the authorized snapshot. No
  // implicit lookup or traversal into another workspace or unlisted object.
  const resolve = (id: string) => { const o=rows.find(x=>x.id===id); return o ? copy(o) : null }
  return {view, refresh, more:()=>load(true), resolve, close(){if (!closed){closed=true;generation++;clear();revision='';report('closed')}}}
}
