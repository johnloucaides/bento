// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Matched, production-default editor benchmark. No upstream source patches.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const upstream = 'a787d6c4a02112484778c6e68d5eed1ab08a1431'
const fork = '7c306fc19face6de3474516943946ce1d50eb2a8'
const edits = process.env.BENTO_BENCH_EDITS ?? '30'
// The initial upstream run reached the saved sample but hit the 70 s
// child limit before verification returned. Keep a bounded per-child limit.
const childTimeoutMs = Math.max(110000, Number(edits) * 1500 + 65000)
assert(Number.isSafeInteger(childTimeoutMs) && childTimeoutMs <= 1565000)
// The check planner detects this browser provider dependency explicitly.
const playwrightModule = process.env.PLAYWRIGHT_MODULE || 'playwright'
const work = mkdtempSync(join(tmpdir(), 'bento-upstream-ab-'))
const tree = join(work, 'upstream')
const shellPath = 'slides/dist-single/Bento_Slides.bento.html'
const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
}).trim()
const results = []
try {
  // The fork provider builds the current checkout. Assert that no runtime
  // source or build input changed relative to the named fork revision.
  // CI may use a shallow PR merge checkout which no longer contains the
  // pinned historical fork object. Fetch that exact object, never a moving
  // branch or an approximate baseline, then retain the runtime diff guard.
  try { git(root, ['cat-file', '-e', fork + '^{commit}']) }
  catch {
    console.log('BENCH fetching missing pinned fork commit ' + fork)
    git(root, ['fetch', '--no-tags', '--depth=1', 'origin', fork])
    git(root, ['cat-file', '-e', fork + '^{commit}'])
  }
  const changed = git(root, ['diff', '--name-only', fork, 'HEAD']).split('\n').filter(Boolean)
  const allowed = new Set([
    'scripts/test-slides-large-deck-browser.mjs', 'scripts/test-slides-upstream-benchmark.mjs',
    'scripts/check.mjs', 'scripts/lib/test-tiers.mjs',
    '.github/actions/validate-slides/action.yml', 'docs/slides-undo-performance.md',
    // #71 changed only the independent recovery measurement harness.
    '.github/actions/validate-kernel/action.yml', 'docs/incremental-recovery.md',
    'scripts/test-recovery-bounded-ascii-benchmark.mjs', 'scripts/test-recovery-codec-benchmark.mjs',
  ])
  assert(changed.every(p => allowed.has(p)), 'fork runtime differs from pinned revision: ' + changed.filter(p => !allowed.has(p)).join(', '))
  const run = (variant, commit, shell) => {
    const child = spawnSync(process.execPath, [join(root, 'scripts/test-slides-large-deck-browser.mjs')], {
      cwd: root, encoding: 'utf8', timeout: childTimeoutMs, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, BENTO_BENCH_COMPARE: '1', BENTO_BENCH_EDITS: edits, BENTO_BENCH_SHELL: shell,
        GITHUB_STEP_SUMMARY: '', PLAYWRIGHT_MODULE: playwrightModule },
    })
    const line = (child.stdout ?? '').split('\n').find(l => l.startsWith('UPSTREAM BENCH '))
    let record
    try { if (line) record = JSON.parse(line.slice('UPSTREAM BENCH '.length)) } catch {}
    if (!record) {
      const samples = (child.stdout ?? '').split('\n').filter(l => l.startsWith('BENCH sample '))
        .map(l => JSON.parse(l.slice('BENCH sample '.length)))
      record = { status: 'failed', edits: Number(edits),
        completedEditsAtLeast: Math.max(0, ...samples.map(s => Number(s.label.replace(/^edit-/, '')) || 0)),
        samples: samples.map(s => ({ label: s.label, bytes: s.usedSize, previews: s.previews })),
        lastPhase: (child.stdout ?? '').split('\n').filter(l => l.startsWith('BENCH phase ')).at(-1)?.slice('BENCH phase '.length) ?? null,
        error: String(child.error?.message ?? child.stderr ?? 'missing benchmark record').slice(0, 500) }
    }
    if (child.status !== 0 || child.error) record.status = 'failed'
    const result = { variant, commit, ...record }
    results.push(result)
    console.log('UPSTREAM COMPARISON ' + JSON.stringify(result))
    if (result.status !== 'passed') console.error(variant + ': ' + (child.stderr ?? '').slice(-1500))
  }
  // Run fork first, so even an upstream checkout/build failure does not
  // prevent a new pinned fork measurement. Browser subprocesses never overlap.
  run('fork', fork, join(root, shellPath))
  try {
    mkdirSync(tree)
    git(tree, ['init', '-q'])
    git(tree, ['-c', 'credential.helper=', '-c', 'http.extraheader=', 'fetch', '--depth=1', 'https://github.com/nyblnet/bento.git', upstream])
    git(tree, ['checkout', '--detach', 'FETCH_HEAD'])
    assert.equal(git(tree, ['rev-parse', 'HEAD']), upstream)
    // Reuse only byte-identical locked dependency sets, not a different
    // upstream toolchain. Fail explicitly if the dependency lock changes.
    assert.deepEqual(readFileSync(join(tree, 'slides/package-lock.json')), readFileSync(join(root, 'slides/package-lock.json')))
    cpSync(join(root, 'slides/node_modules'), join(tree, 'slides/node_modules'), { recursive: true, verbatimSymlinks: true })
    execFileSync('npm', ['run', 'build:single'], { cwd: join(tree, 'slides'), stdio: 'inherit', timeout: 45000,
      env: { ...process.env, BENTO_TEST_SEAL: '0' } })
    run('upstream', upstream, join(tree, shellPath))
  } catch (err) {
    const result = { variant: 'upstream', commit: upstream, status: 'failed', phase: 'checkout/build', error: String(err.message).slice(0, 300) }
    results.push(result)
    console.log('UPSTREAM COMPARISON ' + JSON.stringify(result))
  }
  if (results.every(r => r.status === 'passed')) {
    assert.equal(results[0].bodyBytes, results[1].bodyBytes)
    assert.equal(results[0].mediaChars, results[1].mediaChars)
    assert.equal(results[0].completedEdits, Number(edits))
    assert.equal(results[1].completedEdits, Number(edits))
    console.log('ok    both pinned editors completed identical production-default workload')
  } else {
    console.log('FAIL  matched upstream/fork benchmark incomplete')
    process.exitCode = 1
  }
} finally { rmSync(work, { recursive: true, force: true }) }
