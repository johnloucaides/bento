#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// The text of #bento-doc: picture data LAST, on its own line (kernel/src/save.ts docText).
//
//   node scripts/test-doc-layout.ts
//
// WHY. The block was one line of JSON with `assets` wherever its key fell; one
// photo made that line megabytes of base64 mixed in with the slides, and an
// agent reading the file line by line (as the Tooling note invites) cannot stop
// partway through a line. Now `assets` is always the last key and starts its
// own line; the note says to stop before it.
//
// WHAT THIS PROVES
//   1. docText: no assets → exactly JSON.stringify (one line, every app's
//      output unchanged); with assets → two lines, the second starting
//      "assets":, parsing back to the same document with assets last and every
//      other key in its order; a nested "assets" (an embedded document) stays
//      on line 1
//   2. the real write path (encodeDocBody, plain) writes docText; a password
//      still writes an envelope, untouched by the layout
//   3. both plain save paths go through docText, and none stringifies the
//      document into the block on its own
//   4. the shared recovery key (docfields.ts docContentKey, spaces' and dash's)
//      is the same for a document and for that document saved and read back,
//      wherever `assets` sat — so the move cannot raise a Restore banner by
//      itself (slides' own key, and a real save → reopen, are in
//      test-slides-doc-layout-browser.mjs)

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { preparePlainSaveBody, SAVE_PART_CHARS } from '../kernel/src/save-body-parts.ts'
import { fileURLToPath } from 'node:url'
import { configureApp } from '../kernel/src/app.ts'
import { docText, encodeDocBody, setEncryptionPassword } from '../kernel/src/save.ts'
import { docContentKey } from '../kernel/src/docfields.ts'

const FAILS: string[] = []
const ok = (cond: boolean, name: string, detail?: unknown) => {
  if (!cond) FAILS.push(name)
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${!cond && detail !== undefined ? '  → ' + JSON.stringify(detail).slice(0, 200) : ''}`)
}
const read = (p: string) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8')

const PNG = 'data:image/png;base64,' + 'A'.repeat(5000)
const base = () => ({ $schema: 'x', format: 'bento/slides', version: 1, title: 't', slides: [{ id: 's', elements: [] }] })

console.log('the layout')
{
  const plain = base()
  ok(docText(plain) === JSON.stringify(plain), 'no assets: exactly JSON.stringify, one line')
  const withPics = { ...base(), assets: { a1: PNG }, collab: { on: false } }
  const text = docText(withPics)
  const lines = text.split('\n')
  ok(lines.length === 2 && lines[1].startsWith('"assets":'), `with assets: two lines, the second starting "assets": (${lines.length} lines)`)
  ok(!lines[0].includes('AAAAAAAAAA') && lines[0].length < 200, `line 1 carries no picture data (${lines[0].length} chars of ${text.length})`)
  ok(JSON.stringify(JSON.parse(text)) === JSON.stringify({ ...base(), collab: { on: false }, assets: { a1: PNG } }),
    'it parses back to the same document, assets last, every other key in its order')
  const early = docText({ assets: { a1: PNG }, ...base() })
  ok(early.split('\n')[1].startsWith('"assets":') && Object.keys(JSON.parse(early)).pop() === 'assets', 'assets that came FIRST are still written last')
  ok(JSON.stringify(JSON.parse(docText({ assets: {} }))) === '{"assets":{}}', 'a document of nothing but assets is still valid JSON')
  const nested = docText({ ...base(), slides: [{ id: 's', elements: [{ id: 'e', type: 'embed', doc: { assets: { n: 'inner' } } }] }], assets: { a1: PNG } }).split('\n')
  ok(nested.length === 2 && nested[0].includes('"assets":{"n":"inner"}'), 'an embedded document\'s own "assets" stays on line 1')
}

console.log('\nthe size check before a save')
{
  // fitsIn must agree with what escapedParts() writes, to the character: it is
  // what stops a save writing a file no browser can open again (save.ts
  // MAX_FILE_CHARS). Every kind of growth: `<`, quotes, controls, lone halves.
  const grows = '<b>"\\\u0001\ud800x</b>'
  for (const [name, doc] of [
    ['plain text', base()], ['text that grows', { ...base(), title: grows.repeat(40) }],
    ['pictures', { ...base(), assets: { a1: PNG, [grows]: grows.repeat(40) } }], ['only pictures', { assets: { a1: PNG } }],
  ] as const) {
    const body = preparePlainSaveBody(doc)!
    const n = [...body.escapedParts()].join('').length
    const fits = (limit: number) => body.fitsIn?.(limit)
    ok(fits(n) === true && fits(n - 1) === false, `${name}: fits in exactly its written length and in no less (${n})`, [fits(n), fits(n - 1)])
  }
}

console.log('\nthe write path')
{
  configureApp({ appName: 'Bento Slides', format: 'bento/slides', shellName: 'Bento_Slides.bento.html' } as never)
  const d = { ...base(), assets: { a1: PNG } }
  ok(await encodeDocBody(d as never) === docText(d), 'a plain save writes docText')
  setEncryptionPassword('correct horse')
  const env = JSON.parse(await encodeDocBody(d as never))
  ok(env.format === 'bento/enc' && !JSON.stringify(env).includes('"assets"'), 'with a password it is still one envelope; the layout never reaches ciphertext')
  setEncryptionPassword(null)
  const k = read('kernel/src/save.ts')
  ok(/return serializeBody\(shell, docText\(doc\), doc\)/.test(k) && /\n {2}return docText\(doc\)\n\}/.test(k) && !/serializeBody\(shell, JSON\.stringify\(/.test(k),
    'both plain save paths (serializeWith, encodeDocBody) write docText, and none stringifies the document on its own')
}

console.log('\nthe recovery key')
{
  const { slides, ...head } = base()
  const mid = { ...head, assets: { a1: PNG }, slides, collab: { on: false }, modified: 1 }
  const reread = JSON.parse(docText(mid))
  ok(Object.keys(mid).join() !== Object.keys(reread).join() && Object.keys(reread).pop() === 'assets', 'saving moves assets: the key order differs once read back')
  ok(docContentKey(mid, {}) === docContentKey(reread, {}), 'the kernel recovery key is unchanged by it (keys are compared sorted)')
}


console.log('\nbounded save body parts')
{
  const tricky = 'a'.repeat(SAVE_PART_CHARS - 1) + '😀' + '\ud800' + '\udc00' +
    '\ud800x\udc00' + '"\\\n\u0000' + '</scr' + 'ipt>'
  const fixtures = [
    base(), { assets: {} }, { ...base(), assets: { a: tricky, empty: '', b: '<tag>' } },
    { ...base(), assets: JSON.parse('{"2":"two","1":"one","__proto__":"ordinary"}') },
    { ...base(), title: tricky, assets: { long: tricky.repeat(3) } },
  ]
  for (const d of fixtures) {
    const prepared = preparePlainSaveBody(d)!
    const parts = [...prepared.parts()]
    const escaped = [...prepared.escapedParts()]
    const expected = docText(d)
    ok(parts.join('') === expected, 'parts exactly preserve legacy JSON layout')
    ok(escaped.join('') === expected.replace(/</g, '\\u003c'), 'escaped parts exactly preserve safe raw-text body')
    ok([...parts, ...escaped].every(p => p.length <= SAVE_PART_CHARS), 'all emitted parts bounded')
    ok(Buffer.concat(parts.map(p => Buffer.from(p))).equals(Buffer.from(expected)), 'separate UTF-8 encoding preserves surrogate pairs')
    ok(Buffer.concat(escaped.map(p => Buffer.from(p))).equals(Buffer.from(expected.replace(/</g, '\\u003c'))), 'escaped parts also preserve UTF-8 bytes')
  }
  const d = { ...base(), assets: { a: 'old' } }
  const saved = preparePlainSaveBody(d)!
  const old = docText(d)
  d.assets.a = 'new'
  d.title = 'edited'
  ok([...saved.parts()].join('') === old, 'prepared parts do not observe later live edits')
  ok(preparePlainSaveBody({ assets: { a: 1 } }) === null &&
    preparePlainSaveBody({ assets: null }) === null &&
    preparePlainSaveBody({ assets: { toJSON: () => ({ a: 'x' }) } }) === null,
    'unsupported asset maps use legacy fallback')
}
{
  const d = { ...base(), slides: Array.from({ length: 1487 }, (_, i) => ({ id: 's' + i, notes: 'N'.repeat(4000) })),
    assets: Object.fromEntries(Array.from({ length: 135 }, (_, i) => ['a' + i, 'A'.repeat(999_996) + String(i).padStart(4, '0')])) }
  const legacy = docText(d)
  const expectedHash = createHash('sha256').update(legacy).digest('hex')
  const hash = createHash('sha256')
  let chars = 0, max = 0, count = 0, assetMapStringifies = 0
  const stringify = JSON.stringify
  JSON.stringify = ((v: unknown, ...args: unknown[]) => {
    if (v === d.assets) assetMapStringifies++
    return Reflect.apply(stringify, JSON, [v, ...args])
  }) as typeof JSON.stringify
  try {
    const prepared = preparePlainSaveBody(d)!
    for (const part of prepared.parts()) {
      chars += part.length; max = Math.max(max, part.length); count++
      hash.update(part)
    }
  } finally { JSON.stringify = stringify }
  ok(chars >= 140_000_000 && chars === legacy.length && hash.digest('hex') === expectedHash,
    '141 MB fixture has exact legacy byte digest without joining parts')
  ok(max <= SAVE_PART_CHARS && assetMapStringifies === 0, 'bounded parts never stringify complete asset map')
  console.log('  measured: ' + chars + ' chars, ' + count + ' parts, max ' + max + ' chars')
}

console.log(FAILS.length ? `\n${FAILS.length} FAILED` : '\nall checks passed')
process.exit(FAILS.length ? 1 : 0)
