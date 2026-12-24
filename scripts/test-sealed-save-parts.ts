#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// A sealed document (password, or the app's own key) is written in pieces, and what
// comes out is the bento/enc envelope every released app reads.
//
//   node scripts/test-sealed-save-parts.ts
//
// It used to be made of whole copies: the JSON, its bytes, a string grown byte by
// byte, its base64, and the JSON around that. 100 MB took 4 GB and froze the page for
// 13 s, 200 MB ended the tab (test-slides-sealed-save-browser.mjs measures the app).
// The reader below is written out here, not taken from the app: it is what released
// files do (JSON.parse, atob, PBKDF2 or HKDF, AES-GCM), so a changed format shows.

const g = globalThis as Record<string, unknown>
g.window ??= globalThis
const save = await import('../kernel/src/save.ts')
const { configureApp } = await import('../kernel/src/app.ts')
configureApp({ appId: 'bento-slides', appName: 'bento/slides', manifestUrl: 'about:blank' })

let checks = 0, failures = 0
const ok = (c: boolean, m: string) => { checks++; if (!c) failures++; console.log(`  ${c ? 'ok  ' : 'FAIL'}  ${m}`) }

const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
type Env = { format: string; v: number; it?: number; kdf?: string; salt: string; iv: string; data: string }
async function released(text: string, password: string): Promise<string> {
  const env = JSON.parse(text) as Env
  const m = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(env.salt), iterations: env.it! }, m, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(env.iv) }, key, bytes(env.data)))
}

const doc = (mb: number) => ({
  format: 'bento/slides', docId: 'sealed', title: '早い 🚢 </scr' + 'ipt> \u2028 \ud800 lone',
  slides: [{ id: 's', html: 'a <b>word</b> \u0000 "quoted" \\' }],
  assets: Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`pic-${i}`, `data:image/png;base64,${'ABCDEFGHIJKLMNO🚢'.repeat(Math.ceil(mb * 1e6 / 4 / 16))}`])),
})
const same = (a: string, b: object) => { try { return JSON.stringify(JSON.parse(a)) === JSON.stringify(b) } catch { return false } }

console.log('\nwhat is written')
save.setEncryptionPassword('horse')
for (const [name, d] of [
  ['an ordinary document', doc(0.001)], ['an empty one', {}], ['one without pictures', { format: 'bento/slides', docId: 'x', title: '' }],
  ['one the piecewise writer does not take', { docId: 'x', title: 't', assets: { a: 5 } }],
] as Array<[string, object]>) {
  const text = await save.encodeDocBody(d as never)
  const env = JSON.parse(text) as Env
  ok(text === JSON.stringify(env) && Object.keys(env).join() === 'format,v,it,salt,iv,data' && env.format === 'bento/enc' && env.v === 1 && env.it === 600_000, `${name}: the same envelope as before`)
  ok(same(await released(text, 'horse'), d), `${name}: a released app reads the same document`)
  ok(same(await save.decryptEnvelope(env as never, 'horse') as string, d), `${name}: and so does this one`)
}
// every length a base64 group and a piece can end on
let odd = 0
for (let n = 0; n < 3; n++) {
  const d = { docId: 'n', title: 'x'.repeat(24_576 * 8 + n) }
  if (!same(await released(await save.encodeDocBody(d as never), 'horse'), d)) odd++
}
ok(odd === 0, 'whatever its length')

console.log('\na large one')
{
  const d = doc(9)
  let largest = 0, turns = 0, going = true
  const real = globalThis.btoa
  globalThis.btoa = (s: string) => { largest = Math.max(largest, s.length); return real(s) }
  const stringify = JSON.stringify
  let whole = 0
  JSON.stringify = ((v: unknown, ...r: []) => { const s = stringify(v, ...r); if (s && s.length > 4e6) whole++; return s }) as typeof JSON.stringify
  const spin = (async () => { while (going) { await new Promise((r) => setImmediate(r)); turns++ } })()
  const text = await save.encodeDocBody(d as never)
  going = false; await spin
  globalThis.btoa = real; JSON.stringify = stringify
  ok(largest <= 256 * 1024 && whole === 0, `no copy of it is made whole on the way (base64 of ${largest} bytes at most, ${whole} times as JSON)`)
  ok(turns > 0 && same(await released(text, 'horse'), d), 'and it is the same document')
}

console.log('\nwhile it is being written')
{
  const d = doc(2), was = JSON.stringify(d)
  const p = save.encodeDocBody(d as never)
  d.title = 'later'; d.assets['pic-0'] = 'gone'; (d.assets as Record<string, string>).more = 'x'; d.slides.push({ id: 'z', html: '' })
  ok(same(await released(await p, 'horse'), JSON.parse(was)), 'an edit made meanwhile is not half in it')
}

save.setEncryptionPassword(null)
console.log(`\n${checks - failures}/${checks} checks passed`)
process.exit(failures ? 1 : 0)
