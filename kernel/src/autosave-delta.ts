// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Pure recovery journal payload planning. No persistence or security policy
// lives here; the autosave adapter must guard reads/writes and commit the
// manifest + asset updates atomically. Never use this to write a sealed body.
import type { KernelDoc } from './doc.ts'

type Assets = Record<string, string>
export interface RecoveryManifest {
  docId: string
  /** Content-only JSON, without the asset dictionary. */
  metadata: string
  /** Null distinguishes absent assets from an explicitly empty dictionary. */
  assetKeys: string[] | null
}
export interface RecoveryDelta {
  manifest: RecoveryManifest
  put: Assets
  remove: string[]
}

/** Only plain string dictionaries qualify; callers fall back to the existing
 * complete snapshot for other shapes rather than silently dropping content. */
export function recoveryDelta(doc: KernelDoc, previous: Readonly<Assets> = {}): RecoveryDelta | null {
  const { collab: _collab, assets, ...metadata } = doc as KernelDoc & {
    collab?: unknown; assets?: unknown
  }
  if (assets !== undefined && (
    assets === null || typeof assets !== 'object' || Array.isArray(assets) ||
    Object.values(assets).some(value => typeof value !== 'string')
  )) return null
  const current = (assets ?? {}) as Assets
  const keys = Object.keys(current)
  // fromEntries preserves special keys as data, never prototype setters.
  const put = Object.fromEntries(keys.filter(key =>
    !Object.hasOwn(previous, key) || previous[key] !== current[key]
  ).map(key => [key, current[key]]))
  return {
    manifest: { docId: doc.docId, metadata: JSON.stringify(metadata), assetKeys: assets === undefined ? null : keys },
    put,
    remove: Object.keys(previous).filter(key => !Object.hasOwn(current, key)),
  }
}

/** Materialize a complete committed generation. Missing/extra keys or invalid
 * value types fail closed. Same-key stale values cannot be detected here:
 * atomic generation binding is a requirement of the persistence adapter. */
export function materializeRecovery(manifest: RecoveryManifest, assets: Readonly<Assets>): string | null {
  try {
    const metadata = JSON.parse(manifest.metadata) as Record<string, unknown>
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) ||
      metadata.docId !== manifest.docId || Object.hasOwn(metadata, 'assets') ||
      Object.hasOwn(metadata, 'collab')) return null
    const keys = manifest.assetKeys
    const present = Object.keys(assets)
    if (keys === null) return present.length === 0 ? JSON.stringify(metadata) : null
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string') ||
      new Set(keys).size !== keys.length || keys.length !== present.length ||
      keys.some(key => !Object.hasOwn(assets, key) || typeof assets[key] !== 'string')) return null
    return JSON.stringify({ ...metadata, assets: Object.fromEntries(keys.map(key => [key, assets[key]])) })
  } catch { return null }
}
