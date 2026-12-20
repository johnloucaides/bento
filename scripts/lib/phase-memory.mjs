// SPDX-License-Identifier: MIT
// Sample successive, non-overlapping workload windows. The caller supplies
// the RSS reader (normally treeMb); samples are not allocation attribution.
import { performance } from 'node:perf_hooks'

export function phaseMemory({ read, now = () => performance.now(), everyMs = 100 }) {
  if (typeof read !== 'function' || !Number.isFinite(everyMs) || everyMs < 0) throw new TypeError('invalid sampler')
  const rows = new Map()
  let current = null, started = 0, stopped = false, timer = null
  const observe = () => {
    try {
      const value = read()
      return Number.isFinite(value) && value >= 0 ? value : null
    } catch { return null }
  }
  const add = (row, value) => {
    if (value === null) { row.missed++; return }
    row.samples++
    row.peakMiB = Math.max(row.peakMiB ?? 0, value)
  }
  const sample = () => {
    if (current && !stopped) add(current, observe())
  }
  const report = () => [...rows.values()].map(row => ({ ...row }))
  const mark = name => {
    if (stopped) throw Error('sampler stopped')
    if (typeof name !== 'string' || !name.trim()) throw Error('missing phase name')
    const t = now(), value = observe()
    if (current) {
      add(current, value)
      current.durationMs += t - started
    }
    if (!rows.has(name)) rows.set(name, { phase: name, durationMs: 0, samples: 0, missed: 0, peakMiB: null })
    current = rows.get(name)
    started = t
    // A transition sample is deliberately shared by both adjacent phases.
    add(current, value)
    if (everyMs && !timer) {
      timer = setInterval(sample, everyMs)
      timer.unref()
    }
  }
  const stop = () => {
    if (!stopped) {
      if (current) {
        const t = now()
        sample()
        current.durationMs += t - started
      }
      stopped = true
      if (timer) clearInterval(timer)
    }
    return report()
  }
  return { mark, sample, stop }
}
