// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
import type { BentoDoc } from '../model'

// Compare JSON-shaped metadata without serializing large inline strings.
// The position list disambiguates the null placeholders from actual nulls.
// String values are immutable; retaining a reference does not copy their bytes.
type Fingerprint = { json: string; large: Array<{ at: number; value: string }> }
function fingerprint(value: unknown): Fingerprint {
  const large: Fingerprint['large'] = []
  let at = 0
  const json = JSON.stringify(value, (_key, v) => {
    at++
    if (typeof v === 'string' && v.length > 4096) {
      large.push({ at, value: v })
      return null
    }
    return v
  })
  return { json, large }
}
function equal(a: Fingerprint, b: Fingerprint): boolean {
  return a.json === b.json && a.large.length === b.large.length &&
    a.large.every((v, i) => v.at === b.large[i].at && v.value === b.large[i].value)
}

function sameAssets(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every(k => Object.hasOwn(b, k) && a[k] === b[k])
}

// Date/time fields were refreshed on every doc event before this optimization.
// Keep that behavior for those slides, but not for the other previews.
function hasClock(f: Fingerprint): boolean {
  const clock = /\{\{\s*(?:date|time)(?::|\s*\}\})/i
  return clock.test(f.json) || f.large.some(v => !v.value.startsWith('data:') && clock.test(v.value))
}

type Snapshot = {
  chrome: string
  global: Fingerprint
  assets: Record<string, string>
  slides: Fingerprint[]
}

function snapshot(doc: BentoDoc, width: number, offline: boolean): Snapshot {
  return {
    // Structural changes affect existing index-bound controls and page fields.
    chrome: JSON.stringify([doc.present?.numberHidden,
      doc.slides.map(s => [s.id, s.stateOf, s.hidden, s.unnumbered, s.stateOf ? s.name : null])]),
    global: fingerprint([doc.size, doc.theme, doc.title, doc.meta, doc.present, doc.fonts, width, offline]),
    assets: { ...doc.assets },
    slides: doc.slides.map(s => fingerprint([s.background, s.elements])),
  }
}

/** Tracks what the sidebar last rendered, not merely what the current slide
 * contains. In-place edits, derived updates and remote edits are all observed.
 * A changed shared dependency conservatively invalidates every preview.
 * The editor still owns structural rebuilds and the actual DOM rendering. */
export class ThumbnailChanges {
  private last?: Snapshot

  reset(doc: BentoDoc, width: number, offline: boolean): void {
    this.last = snapshot(doc, width, offline)
  }

  scan(doc: BentoDoc, width: number, offline: boolean): { rebuild: boolean; dirty: number[] } {
    const next = snapshot(doc, width, offline)
    const prev = this.last
    this.last = next
    if (!prev || prev.chrome !== next.chrome) return { rebuild: true, dirty: [] }
    const all = !equal(prev.global, next.global) || !sameAssets(prev.assets, next.assets)
    const dirty: number[] = []
    next.slides.forEach((f, i) => {
      if (all || !equal(prev.slides[i], f) || hasClock(f)) dirty.push(i)
    })
    return { rebuild: false, dirty }
  }
}
