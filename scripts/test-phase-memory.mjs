// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import { phaseMemory } from './lib/phase-memory.mjs'

let t = 0, rss = 100
const p = phaseMemory({ read: () => rss, now: () => t, everyMs: 0 })
p.mark('boot')
t = 10; rss = 300; p.sample()
t = 20; rss = 200; p.mark('edit')
t = 25; rss = 180; p.sample()
t = 30; rss = 240; p.mark('recovery')
t = 50; rss = 700; p.sample()
t = 60; rss = 250; p.mark('edit')
t = 70; rss = 220; p.sample()
t = 80; rss = 190
const rows = p.stop()
assert.deepEqual(rows, [
  { phase: 'boot', durationMs: 20, samples: 3, missed: 0, peakMiB: 300 },
  { phase: 'edit', durationMs: 30, samples: 6, missed: 0, peakMiB: 250 },
  { phase: 'recovery', durationMs: 30, samples: 3, missed: 0, peakMiB: 700 },
])
assert.deepEqual(p.stop(), rows)
rows[0].peakMiB = 0
assert.equal(p.stop()[0].peakMiB, 300)
assert.throws(() => p.mark('save'), /stopped/)
console.log('ok    phase peaks, shared boundaries and repeated-window duration')

const q = phaseMemory({ read: () => { throw Error('ps failed') }, now: () => 0, everyMs: 0 })
q.mark('unavailable')
q.sample()
assert.deepEqual(q.stop(), [{ phase: 'unavailable', durationMs: 0, samples: 0, missed: 3, peakMiB: null }])
assert.throws(() => phaseMemory({ read: null }), /invalid/)
console.log('ok    failed observations are not reported as zero memory')
