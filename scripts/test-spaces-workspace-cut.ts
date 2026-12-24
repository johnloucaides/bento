// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Taking a document's live-session keys out of its text without parsing it
// (spaces/src/workspace.ts cutMembers). It must leave exactly what parsing,
// deleting and writing would: a miss would keep a room's private keys in a
// workspace that is handed on. Random documents, with quotes, backslashes,
// brackets and the key's own name in their strings, are compared with that.
import { cutMembers, withoutCapabilities } from '../spaces/src/workspace.ts'

let failures = 0, checks = 0
const ok = (c: boolean, what: string) => { checks++; if (!c) { failures++; console.log('  FAIL  ' + what) } }
let r = 7
const rnd = (n: number) => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) % n }
const bits = ['"', '\\', '\\"', '{', '}', '[', ']', ',', ':', 'collab', '"collab":', '<', 'é漢', '\n', 'a', '\\\\']
const text = () => Array.from({ length: rnd(6) }, () => bits[rnd(bits.length)]).join('')
const value = (d: number): unknown => {
  const k = rnd(d > 2 ? 4 : 6)
  if (k === 4) return Array.from({ length: rnd(4) }, () => value(d + 1))
  if (k === 5) return Object.fromEntries(Array.from({ length: rnd(4) }, () => [text(), value(d + 1)]))
  return [text(), rnd(1000) / 7, rnd(2) === 0, null][k]
}
for (let i = 0; i < 20000; i++) {
  const doc: Record<string, unknown> = {}
  for (let k = rnd(5); k >= 0; k--) doc[rnd(4) ? text() : 'collab'] = value(0)
  const json = rnd(2) ? JSON.stringify(doc) : JSON.stringify(doc, null, rnd(3))
  const want = structuredClone(doc); delete want.collab
  let got: unknown
  try { got = JSON.parse(cutMembers(json, ['collab'])) } catch (e) { got = String(e) }
  if (JSON.stringify(got) !== JSON.stringify(want)) { ok(false, `${json} became ${JSON.stringify(got)}`); if (failures > 5) break } else checks++
}
ok(withoutCapabilities('{"a":1,"\\u0063ollab":{"ownerPriv":"k"},"b":2}') === '{"a":1,"b":2}', 'a key written with an escape is found')
ok(withoutCapabilities('{"collab":1,"a":2,"collab":{"x":[1,2]}}') === '{"a":2}', 'and so is each of two')
ok(withoutCapabilities(' {"a":{"collab":1}} ') === ' {"a":{"collab":1}} ', 'one deeper down is content, and an untouched document keeps its exact text')
ok(withoutCapabilities('{"collab":1}') === '{}', 'a document that is nothing else becomes empty')
for (const bad of ['', 'x', '[{"collab":1}]', '"collab"', '{"collab":1', '{"collab', 'null']) ok(withoutCapabilities(bad) === bad, `not a whole object, left as it is: ${bad}`)
ok(withoutCapabilities('{"collab":1,"a":"<b>"}') === '{"a":"\\u003cb>"}', '"<" stays escaped for the file')
console.log(failures ? `${failures} of ${checks} checks FAILED` : `all ${checks} checks passed`)
process.exit(failures ? 1 : 0)
