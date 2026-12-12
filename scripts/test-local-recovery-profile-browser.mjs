// SPDX-License-Identifier: MIT
// Isolated production local recovery path; no extension or packaged editor.
// Real IndexedDB, exact legacy snapshot strings, no production hooks.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { phaseMemory } from './lib/phase-memory.mjs'
import { treeMb } from './lib/job-memory.mjs'

const mode = process.env.BENTO_LOCAL_CAPTURE_MODE ?? 'legacy'
assert(['legacy', 'bounded'].includes(mode))
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = mkdtempSync(join(tmpdir(), 'local-recovery-profile-'))
let bundle
try {
  const entry = join(dir, 'entry.ts'), out = join(dir, 'bundle.js')
  writeFileSync(entry, [
    'import * as recovery from ' + JSON.stringify(join(root, 'kernel/src/autosave.ts')),
    'import { configureApp } from ' + JSON.stringify(join(root, 'kernel/src/app.ts')),
    'configureApp({appId:"local-recovery-profile",appName:"Profile",manifestUrl:"https://local-recovery.test/manifest"})',
    ...(mode === 'bounded' ? [
      'import { boundedLocalRecoveryJSON } from ' + JSON.stringify(join(root, 'kernel/src/recovery-local-json.ts')),
      'globalThis.rig = { ...recovery, boundedLocalRecoveryJSON }',
    ] : ['globalThis.rig = recovery']),
  ].join('\n'))
  execFileSync(join(root, 'slides/node_modules/.bin/esbuild'), [entry, '--bundle', '--format=iife', '--log-level=error', '--outfile=' + out])
  bundle = readFileSync(out, 'utf8')
} finally { rmSync(dir, { recursive: true, force: true }) }

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
const phases = phaseMemory({ read: () => treeMb([process.pid]).get(process.pid), everyMs: 50 })
const expected = ['fixture', 'capture', 'recovery-put', 'between', 'version-add', 'complete']
const observed = []
try {
  const page = await browser.newPage()
  await page.route('**/*', r => {
    const url = r.request().url()
    if (url === 'https://local-recovery.test/deck') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><script src="/bundle.js"></script>' })
    if (url === 'https://local-recovery.test/bundle.js') return r.fulfill({ contentType: 'application/javascript', body: bundle })
    return r.abort()
  })
  page.on('console', msg => {
    const prefix = 'LOCAL RECOVERY PHASE '
    if (!msg.text().startsWith(prefix)) return
    const name = msg.text().slice(prefix.length)
    if (!expected.includes(name)) return
    observed.push(name)
    phases.mark(name)
  })
  await page.goto('https://local-recovery.test/deck')
  const stats = await page.evaluate(async mode => {
    const mark = name => console.log('LOCAL RECOVERY PHASE ' + name)
    mark('fixture')
    const doc = { docId: 'local-profile', title: 'Edited', format: 'bento/slides',
      slides: Array.from({ length: 1487 }, (_, i) => ({ id: 's' + i, notes: 'N'.repeat(4000) })),
      assets: Object.fromEntries(Array.from({ length: 135 }, (_, i) => [
        'media-' + i, 'data:image/png;base64,' + 'A'.repeat(999967) + String(i).padStart(12, '0'),
      ])),
      collab: { key: 'NOT-FOR-RECOVERY' } }
    const stringify = JSON.stringify, proto = IDBObjectStore.prototype
    const put = proto.put, add = proto.add
    const rows = [], acknowledgements = []
    let captureMs = 0, captures = 0, chars = 0, candidateActive = false
    JSON.stringify = function(value, ...args) {
      const target = value?.docId === doc.docId && value?.assets && !Object.hasOwn(value, 'collab')
      if (!target || candidateActive) return stringify.call(this, value, ...args)
      captures++
      mark('capture')
      const start = performance.now()
      let result
      candidateActive = true
      try {
        result = mode === 'bounded' ? globalThis.rig.boundedLocalRecoveryJSON(value) : stringify.call(this, value, ...args)
        if (typeof result !== 'string') throw Error('candidate unexpectedly refused canonical fixture')
      } finally { candidateActive = false }
      captureMs += performance.now() - start
      chars = result.length
      return result
    }
    const track = (original, store, phase) => function(value, ...args) {
      if (this.name !== store || value?.docId !== doc.docId) return original.call(this, value, ...args)
      mark(phase)
      const start = performance.now()
      const req = original.call(this, value, ...args)
      const row = { store, chars: value.json.length, at: value.at, callMs: performance.now() - start, ackMs: null, outcome: 'pending' }
      rows.push(row)
      const transaction = this.transaction
      acknowledgements.push(new Promise(resolve => {
        transaction.addEventListener('complete', () => {
          row.ackMs = performance.now() - start
          row.outcome = 'complete'
          mark(store === 'recovery' ? 'between' : 'complete')
          resolve()
        }, { once: true })
        transaction.addEventListener('abort', () => {
          row.outcome = 'abort'
          resolve()
        }, { once: true })
      }))
      return req
    }
    proto.put = track(put, 'recovery', 'recovery-put')
    proto.add = track(add, 'versions', 'version-add')
    let stored
    let timer
    try {
      stored = await globalThis.rig.checkpointRecovery(doc, true)
      // Production's transaction oncomplete handler may resume its awaiting
      // promise before our later observer listener runs. Drain the observer
      // promises explicitly before returning the measurements over CDP.
      await Promise.race([
        Promise.all(acknowledgements),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('transaction observer timeout')), 10000) }),
      ])
    } finally { clearTimeout(timer); JSON.stringify = stringify; proto.put = put; proto.add = add }
    return { mode, stored, captures, captureMs, chars, rows }
  }, mode)
  // Let queued console events reach the host before stopping the sampler.
  await page.evaluate(() => null)
  const phasePeaks = phases.stop()
  assert.deepEqual(observed, expected)
  assert(phasePeaks.every(p => p.samples > 0 && p.peakMiB > 0))
  assert(stats.stored && stats.captures === 1 && stats.chars > 140_000_000)
  assert.deepEqual(stats.rows.map(r => r.store), ['recovery', 'versions'])
  assert(stats.rows.every(r => r.chars === stats.chars && r.ackMs !== null && r.outcome === 'complete'), JSON.stringify(stats))
  assert.equal(stats.rows[0].at, stats.rows[1].at)
  // Read both records through production readers in a fresh page.
  await page.reload()
  const verified = await page.evaluate(async () => {
    const { getRecovery, listVersionSummaries, readVersion } = globalThis.rig
    const id = 'local-profile'
    const recovery = await getRecovery(id)
    const summaries = await listVersionSummaries(id)
    const version = summaries.length === 1 ? await readVersion(id, summaries[0].id) : null
    if (!recovery || !version || recovery.json !== version.json) return false
    const doc = JSON.parse(recovery.json)
    const expected = { docId: 'local-profile', title: 'Edited', format: 'bento/slides',
      slides: Array.from({ length: 1487 }, (_, i) => ({ id: 's' + i, notes: 'N'.repeat(4000) })),
      assets: Object.fromEntries(Array.from({ length: 135 }, (_, i) => [
        'media-' + i, 'data:image/png;base64,' + 'A'.repeat(999967) + String(i).padStart(12, '0'),
      ])) }
    return recovery.json === JSON.stringify(expected) && recovery.at === version.at && doc.title === 'Edited' && doc.slides.length === 1487 &&
      doc.slides.every((s, i) => s.id === 's' + i && s.notes === 'N'.repeat(4000)) &&
      !Object.hasOwn(doc, 'collab') && Object.keys(doc.assets).length === 135 &&
      Array.from({ length: 135 }, (_, i) => doc.assets['media-' + i] ===
        'data:image/png;base64,' + 'A'.repeat(999967) + String(i).padStart(12, '0')).every(Boolean)
  })
  assert(verified, 'exact legacy paired recovery/version restored after reload')
  console.log('LOCAL RECOVERY BENCH ' + JSON.stringify({ ...stats, phasePeaks, verified }))
  console.log('ok    local capture and paired IndexedDB checkpoint restored exactly')
} finally { phases.stop(); await browser.close() }
