#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Pure decoder qualification: no extension or browser storage.
import { planRecoveryChunks, RECOVERY_CHUNK_BYTES, RECOVERY_MAX_CHUNKS } from '../kernel/src/recovery-chunks.ts'

let checks = 0, failures = 0
function ok(value: unknown, name: string) {
  checks++
  if (!value) failures++
  console.log((value ? 'ok    ' : 'FAIL  ') + name)
}
const exactRow = 'incremental envelope decoder restores canonical planner bytes without a whole outer parse'
const mod = await import('../kernel/src/recovery-envelope.ts').catch(() => null)
if (!mod) {
  ok(false, exactRow)
  process.exit(1)
}
const { RecoveryEnvelopeDecoder } = mod
const encoder = new TextEncoder()
const decode = (pieces: Uint8Array[]) => {
  const decoder = new RecoveryEnvelopeDecoder()
  for (const piece of pieces) if (!decoder.push(piece)) break
  return decoder.finish()
}
const plan = (doc: any) => {
  const p = planRecoveryChunks(doc, 1797033600000, null)
  if (!p) throw Error('fixture planner failed')
  return p.sizes.map((_, i) => {
    const piece = p.fresh.get(i)
    if (!piece) throw Error('fixture must be fresh')
    return piece
  })
}
const expected = (pieces: Uint8Array[]) => JSON.parse(Buffer.concat(pieces).toString('utf8'))
const equal = (actual: ReturnType<typeof decode>, want: unknown) =>
  actual.kind === 'snapshot' && JSON.stringify(actual.snapshot) === JSON.stringify(want)
const fixture = {
  docId: 'stream-fixture', title: 'quote: ",\\ snow ☃ rocket 🚀',
  slides: [{ id: 's1', notes: 'newlines\n\t\r, slash \\, astral 🚀, lone surrogate \ud800' }],
  assets: {
    'asset-"\\☃': 'data:text/plain,\\ " \n 🚀 \udc00',
    media: 'A'.repeat(4 * 1024 * 1024 + 17) + '"\\',
  },
  collab: { key: 'not for recovery' },
}
const pieces = plan(fixture)
const want = expected(pieces)
const originalParse = JSON.parse
let largestParse = 0
let actual: ReturnType<typeof decode>
try {
  JSON.parse = (text, reviver) => {
    largestParse = Math.max(largestParse, text.length)
    return originalParse(text, reviver)
  }
  actual = decode(pieces)
} finally { JSON.parse = originalParse }
ok(equal(actual!, want) && largestParse <= RECOVERY_CHUNK_BYTES + 8 &&
  pieces.reduce((sum, p) => sum + p.length, 0) > RECOVERY_CHUNK_BYTES,
  exactRow)
ok(actual!.kind === 'snapshot' && !Object.hasOwn(JSON.parse(actual!.snapshot.json), 'collab'),
  'streamed snapshot excludes collaboration data exactly as planner does')

// Exercise every possible two-piece split, including splits inside escape
// sequences, the header marker, closing suffix and multibyte UTF-8.
const small = plan({ ...fixture, assets: { 'é': '🚀\n\\ " \ud800 \udc00' } })
const wire = new Uint8Array(Buffer.concat(small)), smallWant = expected(small)
let all = true
for (let i = 0; i <= wire.length; i++) {
  all &&= equal(decode([wire.subarray(0, i), wire.subarray(i)]), smallWant)
}
ok(all, 'all byte boundaries preserve UTF-8, escapes and canonical header')
ok(equal(decode(Array.from(wire, v => Uint8Array.of(v))), smallWant),
  'one-byte fragments preserve arbitrary split escape and UTF-8 state')

const raw = (text: string) => decode([encoder.encode(text)])
ok(raw('{"title":"a","at":1,"docId":"d","json":"{}"}').kind === 'unsupported' &&
  raw('{"docId":"d","at":1,"title":"a","extra":1,"json":"{}"}').kind === 'unsupported' &&
  raw('{"docId":"x","docId":"d","at":1,"title":"a","json":"{}"}').kind === 'unsupported',
  'legacy reordered, extra or duplicate header fields are unsupported')
const prefix = '{"docId":"d","at":1,"title":"a","json":"'
for (const [name, tail] of [
  ['bad escape', '\\q"}'], ['bad unicode escape', '\\u12x4"}'],
  ['literal control', '\n"}'], ['missing closing quote', 'abc}'],
  ['missing object suffix', 'abc"'], ['trailing data', 'abc"}x'],
  ['second json field', 'abc","json":"def"}'],
] as const) {
  ok(raw(prefix + tail).kind === 'invalid', 'invalid envelope refuses ' + name)
}
ok(decode([encoder.encode(prefix), Uint8Array.of(0xf0, 0x9f), encoder.encode('"}')]).kind === 'invalid',
  'invalid or truncated UTF-8 never returns a partial snapshot')
ok(raw('{"docId":"d","at":1,"title":"' + 'A'.repeat(300000) + '","json":"{}"}').kind === 'unsupported',
  'noncanonical oversized header cannot grow without bound')
ok(decode([new Uint8Array(RECOVERY_CHUNK_BYTES + 1)]).kind === 'limit',
  'oversized incoming chunk is refused')
const countLimit = new RecoveryEnvelopeDecoder()
for (let i = 0; i <= RECOVERY_MAX_CHUNKS; i++) countLimit.push(new Uint8Array())
ok(countLimit.finish().kind === 'limit', 'excessive chunk count is refused')
const oneShot = new RecoveryEnvelopeDecoder()
oneShot.push(wire)
ok(oneShot.finish().kind === 'snapshot' && !oneShot.push(wire) && oneShot.finish().kind === 'invalid',
  'decoder cannot be reused across snapshots')
console.log(checks - failures + '/' + checks + ' checks passed')
process.exit(failures ? 1 : 0)
