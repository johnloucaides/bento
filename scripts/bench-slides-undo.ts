#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Run separately from CI: node --expose-gc scripts/bench-slides-undo.ts
// Isolates the history payload, not the editor or browser renderer. Decimal MB.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { captureHistoryDoc, restoreHistoryDoc, HistoryCaptureCache } from '../slides/src/history.ts'
import type { BentoDoc } from '../slides/src/model.ts'

const edits = 8
const mode = process.argv[2]
if (!['old', 'phase1', 'phase6a', 'new'].includes(mode ?? '')) {
  const results = ['old', 'phase1', 'phase6a', 'new'].map(kind => {
    const child = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), kind], { encoding: 'utf8' })
    if (child.status !== 0) throw new Error(child.stderr || child.error?.message || String(child.signal))
    return JSON.parse(child.stdout)
  })
  const [old, phase1, phase6a, next] = results
  const reduction = (a: number, b: number) => 100 * (1 - b / a)
  console.log(JSON.stringify({ node: process.version, edits, old, phase1, phase6a, next, reductionPercent: {
    serializedBytes: reduction(old.serializedBytes, next.serializedBytes),
    checkpointMs: reduction(old.checkpointMs, next.checkpointMs),
    retainedHeap: reduction(old.retainedHeap, next.retainedHeap),
    retainedHeapVsPhase1: reduction(phase1.retainedHeap, next.retainedHeap),
    checkpointMsVsPhase6a: reduction(phase6a.checkpointMs, next.checkpointMs),
    slideSerializationsVsPhase6a: reduction(phase6a.slideSerializations, next.slideSerializations),
  } }, null, 2))
} else {
  if (!global.gc) throw new Error('Run with --expose-gc')
  const assets = Object.fromEntries(Array.from({ length: 135 }, (_, i) => [
    `asset-${i}`, `data:image/png;base64,${String(i).padStart(4, '0')}${'A'.repeat(999_974)}`,
  ]))
  const doc = { docId: 'benchmark', title: 'large deck', assets,
    slides: Array.from({ length: 1487 }, (_, i) => ({ id: `slide-${i}`, name: `Slide ${i}`, elements: [
      { id: `text-${i}`, type: 'text', text: 'T'.repeat(3950), x: 0, y: 0 },
    ] })), fonts: [] } as unknown as BentoDoc
  // Force source strings to materialize before the baseline; do not retain the JSON.
  const encodedSize = (value: BentoDoc) => Buffer.byteLength(JSON.stringify(value))
  const deckBytes = encodedSize(doc)
  global.gc()
  global.gc()
  const base = process.memoryUsage().heapUsed
  const history: ReturnType<typeof captureHistoryDoc>[] = []
  let serializedBytes = 0
  let checkpointMs = 0
  let slideSerializations = 0
  const cache = new HistoryCaptureCache()
  const stringify = JSON.stringify
  JSON.stringify = ((value: unknown, ...args: unknown[]) => {
    if (value && typeof value === 'object' && typeof (value as any).id === 'string' &&
      (value as any).id.startsWith('slide-')) slideSerializations++
    return Reflect.apply(stringify, JSON, [value, ...args])
  }) as typeof JSON.stringify
  for (let i = 0; i < edits; i++) {
    const t = performance.now()
    const snapshot: ReturnType<typeof captureHistoryDoc> = mode === 'old' ? { json: JSON.stringify(doc) } : mode === 'phase1'
      ? (() => { const { assets, ...metadata } = doc; return { json: JSON.stringify(metadata), assets: { ...assets } } })()
      : captureHistoryDoc(doc, history.at(-1), mode === 'new' ? cache : undefined)
    checkpointMs += performance.now() - t
    history.push(snapshot)
    serializedBytes += Buffer.byteLength(snapshot.json) + (snapshot.slides?.reduce((n, r) => n + Buffer.byteLength(r), 0) ?? 0)
    doc.title = `Edit ${i}`
    doc.slides[0].elements[0].x = i + 1
  }
  JSON.stringify = stringify
  global.gc()
  global.gc()
  const retainedHeap = process.memoryUsage().heapUsed - base
  // Keep history alive through GC and verify all restore operations afterward.
  for (let i = edits - 1; i >= 0; i--) {
    const restored = restoreHistoryDoc(history[i])
    assert.equal(restored.title, i === 0 ? 'large deck' : `Edit ${i - 1}`)
    assert.deepEqual(restored.assets, assets)
    assert.equal(restored.slides.length, 1487)
    assert.equal(restored.slides[0].elements[0].x, i)
  }
  console.log(JSON.stringify({ deckBytes, serializedBytes: serializedBytes / edits,
    checkpointMs: checkpointMs / edits, retainedHeap, slideSerializations }))
}
