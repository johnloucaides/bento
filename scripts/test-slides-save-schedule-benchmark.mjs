// SPDX-License-Identifier: MIT
// Matched production-default scheduling experiment, not a new save policy.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// The CI planner scans literal paths and browser dependencies. A spawned
// child is not a static import, so declare its inputs explicitly here.
const rig = fileURLToPath(new URL('../scripts/test-slides-large-deck-browser.mjs', import.meta.url))
const shell = fileURLToPath(new URL('../slides/dist-single/Bento_Slides.bento.html', import.meta.url))
assert(existsSync(shell), 'build the packaged Slides shell before running the comparison')
const playwrightModule = process.env.PLAYWRIGHT_MODULE || 'playwright'
const order = process.env.BENTO_BENCH_REVERSE === '1' ? ['drained', 'immediate'] : ['immediate', 'drained']
const results = []
for (const mode of order) {
  const child = spawnSync(process.execPath, [rig], {
    encoding: 'utf8', timeout: 75000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, BENTO_BENCH_EDITS: '30', BENTO_BENCH_COMPARE: '0',
      BENTO_BENCH_PHASE_MEMORY: '1', BENTO_BENCH_SAVE_DETAIL: '1',
      BENTO_BENCH_SAVE_SCHEDULE: mode, GITHUB_STEP_SUMMARY: '', PLAYWRIGHT_MODULE: playwrightModule },
  })
  const line = (child.stdout ?? '').split('\n').find(l => l.startsWith('BENCH metrics '))
  let row
  try { if (line) row = JSON.parse(line.slice('BENCH metrics '.length)) } catch {}
  if (child.status !== 0 || child.error || !row) {
    console.log('SAVE SCHEDULE BENCH ' + JSON.stringify({ mode, status: 'failed',
      error: String(child.error?.message ?? child.stderr ?? 'missing metrics').slice(-2000) }))
    console.error((child.stdout ?? '').slice(-4000))
    process.exitCode = 1
    continue
  }
  assert.equal(row.schedule?.mode, mode)
  assert.equal(row.schedule.manualPairAcknowledged, true)
  const result = { mode, status: 'passed', ...row }
  results.push(result)
  console.log('SAVE SCHEDULE BENCH ' + JSON.stringify(result))
}
assert.equal(results.length, 2, 'both schedules must pass')
for (const key of ['bodyBytes', 'mediaChars', 'slides', 'edits', 'savedBytes']) assert.equal(results[0][key], results[1][key], key)
console.log('ok    both schedules saved identical fixture and acknowledged a full manual checkpoint pair')
