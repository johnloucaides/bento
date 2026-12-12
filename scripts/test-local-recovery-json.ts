// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { boundedLocalRecoveryJSON } from '../kernel/src/recovery-local-json.ts'
import { SAVE_PART_CHARS } from '../kernel/src/save-body-parts.ts'
const fixtures = [
  {docId:'d', assets:{}, title:'end'},
  {docId:'d', assets:{'2':'second','1':'first','q"\\':'a\n\t🚀\ud800\udc00'}, title:'end', optional:undefined},
  {docId:'d', assets:{big:'A'.repeat(SAVE_PART_CHARS-1)+'🚀'+ 'B'.repeat(SAVE_PART_CHARS)+'\ud800"\\\u0000'}, slides:[{x:1}]},
  Object.fromEntries([['__proto__','ordinary'],['assets',Object.fromEntries([['__proto__','media'],['10','ten']])],['title','end']]),
]
for (const doc of fixtures) assert.equal(boundedLocalRecoveryJSON(doc), JSON.stringify(doc))
assert.equal(boundedLocalRecoveryJSON({assets:{x:42}}), null)
assert.equal(boundedLocalRecoveryJSON({assets:{get x(){throw Error('getter must not run')}}}), null)
assert.equal(boundedLocalRecoveryJSON({assets:{x:'a'}, title:'__bento_recovery_asset_slot_6ebd9fb8__'}), null)
assert.equal(boundedLocalRecoveryJSON({assets:{x:'a'}, toJSON(){return {}}}), null)
assert.equal(boundedLocalRecoveryJSON({title:'no assets'}), null)
console.log('ok    bounded candidate preserves legacy JSON bytes, order, escaping and conservative fallback')
