// Isolated synthetic contract spike for Forge #1933/#1934.
// Do not import into the shipped runtime or use real data.
export function createSyntheticLibrary(fixtures) {
  // Test-only provider: no security boundary, cryptography, persistence or transport.
  const catalog = new Map();
  const handles = new WeakMap();
  const revoked = new Set();
  const id = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);
  const page = (items, offset = 0, limit = 100) => {
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new Error("invalid pagination");
    const next = offset + limit;
    return { items: items.slice(offset, next), next: next < items.length ? next : null };
  };
  const deny = () => { throw new Error("not authorized"); };
  for (const fixture of fixtures) {
    if (!id(fixture.id) || catalog.has(fixture.id) || !id(fixture.revision) ||
        typeof fixture.title !== "string" || !Array.isArray(fixture.readers) ||
        !Array.isArray(fixture.inspectors) || !Array.isArray(fixture.objects))
      throw new Error("invalid fixture");
    const objects = new Map();
    for (const o of fixture.objects) {
      if (!id(o.id) || objects.has(o.id) || !id(o.type) ||
          !Number.isSafeInteger(o.size) || o.size < 0 || !Array.isArray(o.refs) ||
          !o.refs.every(id)) throw new Error("invalid object");
      objects.set(o.id, { id: o.id, type: o.type, size: o.size, refs: [...o.refs] });
    }
    for (const o of objects.values())
      if (o.refs.some(ref => !objects.has(ref))) throw new Error("dangling reference");
    catalog.set(fixture.id, {
      id: fixture.id, title: fixture.title, revision: fixture.revision,
      readers: new Set(fixture.readers), inspectors: new Set(fixture.inspectors),
      objects,
    });
  }
  const visible = (actor, entry) => !revoked.has(actor) && entry.readers.has(actor);
  const descriptor = (entry) => ({
    id: entry.id, title: entry.title, revision: entry.revision,
    availability: "synthetic-memory", integrity: "unverified",
    encryption: "not-implemented",
  });
  const session = (handle) => {
    const state = handles.get(handle);
    if (!state || !visible(state.actor, state.entry)) return deny();
    return state;
  };
  return Object.freeze({
    capabilities: Object.freeze({ provider: "synthetic-local", remote: false,
      persistence: false, encryption: false, securityBoundary: false }),
    // actor is injected by the test harness, never an authenticated identity.
    list(actor, { offset = 0, limit = 100, query = "" } = {}) {
      if (typeof query !== "string" || query.length > 256) throw new Error("invalid query");
      const q = query.toLowerCase();
      return page([...catalog.values()].filter(e => visible(actor, e) &&
        e.title.toLowerCase().includes(q)).map(descriptor), offset, limit);
    },
    open(actor, workspaceId, revision) {
      const entry = catalog.get(workspaceId);
      if (!entry || !visible(actor, entry) || revision !== entry.revision) return deny();
      const handle = Object.freeze({});
      handles.set(handle, { actor, entry });
      return { handle, workspace: descriptor(entry) };
    },
    inspect(handle, { offset = 0, limit = 100 } = {}) {
      const { actor, entry } = session(handle);
      if (!entry.inspectors.has(actor)) return deny();
      return page([...entry.objects.values()].map(o => ({
        ...o, refs: [...o.refs], revision: entry.revision,
        residency: "synthetic-memory", state: "fixture", integrity: "unverified",
        encryption: "not-implemented",
      })), offset, limit);
    },
    close(handle) { handles.delete(handle); },
    revoke(actor) { revoked.add(actor); },
  });
}
