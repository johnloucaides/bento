// Run from a full checkout: node scripts/test-protected-slides.ts
// Uses the real model and Store but a synthetic in-memory broker channel.
// Does not qualify the editor, browser, IPC, OpenTDF or host isolation.
import assert from 'node:assert/strict'
import { register } from 'node:module'
register('./lib/ts-resolve-hooks.mjs', import.meta.url)
const { newDoc } = await import('../slides/src/model.ts')
const { openProtectedSlides } = await import('../slides/src/protected-slides.ts')
const doc = newDoc()
let json = JSON.stringify(doc)
let revision = 'a'.repeat(32)
let writes = 0
const channel = {
  async open() { return { revision, documentId: doc.docId, json, mode: 'edit' as const } },
  async commit(request: { base: string; operation: string; json: string }) {
    assert.equal(request.base, revision)
    json = request.json
    revision = 'b'.repeat(32)
    writes++
    return { kind: 'committed' as const, revision, operation: request.operation }
  },
  async close() {},
}
const session = await openProtectedSlides(channel)
session.store.commit(() => { session.store.doc.title = 'protected edit' })
assert.equal(await session.save(), 'saved')
assert.equal(writes, 1)
assert.equal(session.store.dirty, false)
await session.close()
const reopened = await openProtectedSlides(channel)
assert.equal(reopened.store.doc.title, 'protected edit')
assert.equal(reopened.store.doc.docId, doc.docId)
await reopened.close()
const invalid = { ...channel, async open() { return { ...await channel.open(), documentId: 'wrong' } } }
await assert.rejects(openProtectedSlides(invalid), /identity mismatch/)
console.log('protected slides model/store round trip passed (synthetic channel)')
