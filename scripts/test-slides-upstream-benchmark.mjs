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
const shellPath = 'slides/dist-single/Bento_Slides.bento.html'
const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
}).trim()
const results = []
const repos = {
  fork: 'https://github.com/johnloucaides/bento.git',
  upstream: 'https://github.com/nyblnet/bento.git',
}
// Always build exact detached revisions. Never label the working tree's
// shell with a historical SHA based on an evolving path allowlist.
function checkout(variant, commit) {
  const tree = join(work, variant)
  mkdirSync(tree)
  git(tree, ['init', '-q'])
  git(tree, ['-c', 'credential.helper=', '-c', 'http.extraheader=', 'fetch',
    '--depth=1', '--no-tags', repos[variant], commit])
  git(tree, ['checkout', '--detach', 'FETCH_HEAD'])
  assert.equal(git(tree, ['rev-parse', 'HEAD']), commit)
  return tree
}
function build(tree, dependencies) {
  assert.deepEqual(readFileSync(join(tree, 'slides/package-lock.json')),
    readFileSync(join(dependencies, 'package-lock.json')))
  if (dependencies !== join(tree, 'slides')) {
    cpSync(join(dependencies, 'node_modules'), join(tree, 'slides/node_modules'),
      { recursive: true, verbatimSymlinks: true })
  }
  execFileSync('npm', ['run', 'build:single'], {
    cwd: join(tree, 'slides'), stdio: 'inherit', timeout: 45000,
    env: { ...process.env, BENTO_TEST_SEAL: '0' },
  })
  return join(tree, shellPath)
}
try {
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
  // Compare exact source trees and byte-identical dependency locks.
  // If today's checkout has a different lock, install the historical lock
  // once in the isolated fork checkout; use that same dependency set for both.
  let forkTree, upstreamTree, dependencies
  try {
    forkTree = checkout('fork', fork)
    upstreamTree = checkout('upstream', upstream)
    const pinnedLock = readFileSync(join(forkTree, 'slides/package-lock.json'))
    assert.deepEqual(pinnedLock, readFileSync(join(upstreamTree, 'slides/package-lock.json')),
      'pinned dependency locks differ')
    if (pinnedLock.equals(readFileSync(join(root, 'slides/package-lock.json')))) {
      dependencies = join(root, 'slides')
    } else {
      dependencies = join(forkTree, 'slides')
      console.log('BENCH installing exact pinned dependency lock')
      execFileSync('npm', ['ci', '--no-audit', '--no-fund'], {
        cwd: dependencies, stdio: 'inherit', timeout: 120000,
      })
    }
  } catch (err) {
    for (const [variant, commit] of [['fork', fork], ['upstream', upstream]]) {
      const result = { variant, commit, status: 'failed', phase: 'checkout/dependencies',
        error: String(err.message).slice(0, 300) }
      results.push(result)
      console.log('UPSTREAM COMPARISON ' + JSON.stringify(result))
    }
  }
  if (forkTree && upstreamTree && dependencies && results.length === 0) {
    // Build before running either workload to avoid build activity between
    // browser samples. A build failure still permits the other variant to run.
    const ready = []
    for (const [variant, commit, tree] of [['fork', fork, forkTree], ['upstream', upstream, upstreamTree]]) {
      try {
        const shell = build(tree, dependencies)
        ready.push({ variant, commit, shell })
      } catch (err) {
        const result = { variant, commit, status: 'failed', phase: 'build',
          error: String(err.message).slice(0, 300) }
        results.push(result)
        console.log('UPSTREAM COMPARISON ' + JSON.stringify(result))
      }
    }
    for (const { variant, commit, shell } of ready) run(variant, commit, shell)
  }
  if (results.length === 2 && results.every(r => r.status === 'passed')) {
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
