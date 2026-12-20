// Full-checkout synthetic-channel test; does not qualify browser/native IPC or KAS.
import assert from 'node:assert/strict'
import { register } from 'node:module'
register('./lib/ts-resolve-hooks.mjs', import.meta.url)
const { newDoc, defaultText, defaultShape } = await import('../slides/src/model.ts')
const { openProtectedSlides } = await import('../slides/src/protected-slides.ts')
const { canEditCanvas, editCanvas } = await import('../slides/src/protected-canvas.ts')
const doc = newDoc()
const shape = defaultShape('rect'), text = defaultText()
doc.slides[0].elements.push(shape, text)
let json = JSON.stringify(doc), revision = 'a'.repeat(32), writes = 0
const channel = {
  async open() { return { revision, documentId: doc.docId, json, mode:'edit' as const } },
  async commit(p: { base:string; operation:string; json:string }) {
    assert.equal(p.base,revision); json=p.json; revision='b'.repeat(32); writes++
    return { kind:'committed' as const, revision, operation:p.operation }
  },
  async close() {},
}
const s = await openProtectedSlides(channel)
assert.equal(canEditCanvas(s.store.doc,0,shape.id),true)
assert.equal(editCanvas(s.store.doc,0,shape.id,{x:42,y:30,w:200,h:100},change=>s.store.commit(change)),true)
assert.equal(editCanvas(s.store.doc,0,text.id,{text:'literal <tag>'},change=>s.store.commit(change)),true)
assert.equal(s.store.dirty,true)
assert.equal(await s.save(),'saved')
assert.equal(writes,1)
await s.close()
const r = await openProtectedSlides(channel)
assert.equal(r.store.doc.slides[0].elements[0].x,42)
assert.equal(r.store.doc.slides[0].elements[1].type,'text')
const saved = r.store.doc.slides[0].elements[1]
assert.equal(saved.type==='text' && saved.html,'literal &lt;tag&gt;')
assert.equal(r.store.dirty,false)
await r.close()
console.log('Protected graphical model round trip passed (synthetic channel)')
