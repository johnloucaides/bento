// SPDX-License-Identifier: MIT
// Matched fresh-browser legacy versus bounded local capture experiment.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// Explicit dependency hints for the CI planner: spawned child needs
// slides/node_modules/.bin/esbuild and PLAYWRIGHT_MODULE.
const rig = fileURLToPath(new URL('../scripts/test-local-recovery-profile-browser.mjs', import.meta.url))
if (!existsSync(new URL('../kernel/src/recovery-local-json.ts', import.meta.url))) {
  console.log('FAIL bounded local capture candidate available for comparison')
  process.exit(1)
}
console.log('ok    bounded local capture candidate available for comparison')
const results = []
for (const mode of ['legacy', 'bounded']) {
  const child = spawnSync(process.execPath, [rig], {
    encoding: 'utf8', timeout: 45000, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, BENTO_LOCAL_CAPTURE_MODE: mode },
  })
  const line = (child.stdout ?? '').split('\n').find(l => l.startsWith('LOCAL RECOVERY BENCH '))
  if (child.status !== 0 || child.error || !line) {
    console.error('LOCAL CAPTURE FAILURE ' + JSON.stringify({mode, error: String(child.error?.message ?? child.stderr ?? 'missing metrics').slice(-4000)}))
    process.exitCode = 1
    continue
  }
  const row = JSON.parse(line.slice('LOCAL RECOVERY BENCH '.length))
  assert(row.verified && row.mode === mode && row.stored && row.captures === 1)
  results.push(row)
  console.log('LOCAL CAPTURE COMPARISON ' + JSON.stringify(row))
}
assert.equal(results.length, 2)
assert.equal(results[0].chars, results[1].chars)
assert.deepEqual(results[0].rows.map(r => [r.store, r.chars]), results[1].rows.map(r => [r.store, r.chars]))
console.log('ok    both capture variants restored byte-identical legacy records')
