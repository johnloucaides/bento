// SPDX-License-Identifier: MIT
// Experimental local recovery serializer. Not selected by production capture.
// Legacy snapshot.json stays a single exact JSON.stringify string.
// Only the ordinary JSON document model is eligible; callers fall back on null.
import { boundedSaveParts } from './save-body-parts.ts'

const marker = '__bento_recovery_asset_slot_6ebd9fb8__'
const quotedMarker = JSON.stringify(marker)
const plain = (v: object) => [Object.prototype, null].includes(Object.getPrototypeOf(v))
const dataKeys = (v: object) => Object.keys(v).every(k => 'value' in Object.getOwnPropertyDescriptor(v, k)!)

/** The input is already the content-only projection (collab removed).
 * Preserve property enumeration order, JSON escaping and the legacy string
 * record. Construct a rope rather than stringify the complete media map.
 * IDB may flatten it; only a matched browser measurement can establish a win.
 */
export function boundedLocalRecoveryJSON(content: object): string | null {
  if (!plain(content) || 'toJSON' in content || !dataKeys(content)) return null
  const assets = (content as { assets?: unknown }).assets
  if (!assets || typeof assets !== 'object' || Array.isArray(assets) ||
      !plain(assets) || 'toJSON' in assets || !dataKeys(assets)) return null
  const entries = Object.entries(assets)
  if (!entries.every(([, v]) => typeof v === 'string')) return null
  // Preserve the location of assets, including integer-like keys and fields
  // after it. Reject ambiguous slot matches instead of changing the wire.
  const head = JSON.stringify({ ...content, assets: marker })
  const at = head.indexOf(quotedMarker)
  if (at < 0 || head.lastIndexOf(quotedMarker) !== at) return null
  let result = head.slice(0, at) + '{'
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i] as [string, string]
    result += (i ? ',' : '') + JSON.stringify(key) + ':"'
    for (const part of boundedSaveParts(value)) {
      // Splitting at a surrogate-pair boundary preserves JSON well-formedness.
      result += JSON.stringify(part).slice(1, -1)
    }
    result += '"'
  }
  return result + '}' + head.slice(at + quotedMarker.length)
}
