// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Explicitly negotiated current-client recovery restoration. No origin
// fallback, no writes, no implicit compatibility retry.
import type { RecoveryPartReader, RecoveryStatus } from './docstore.ts'
import { RECOVERY_CHUNK_BYTES, RECOVERY_MAX_BYTES, RECOVERY_MAX_CHUNKS } from './recovery-chunks.ts'
import { RecoveryEnvelopeDecoder, type EnvelopeResult } from './recovery-envelope.ts'

export type StreamRestoreResult = Extract<EnvelopeResult, { kind: 'snapshot' }> |
  { kind: 'refused'; reason: string } | { kind: 'absent' }

function validSizes(sizes: unknown): sizes is number[] {
  return Array.isArray(sizes) && sizes.length > 0 && sizes.length <= RECOVERY_MAX_CHUNKS &&
    sizes.every(n => Number.isInteger(n) && n >= 0 && n <= RECOVERY_CHUNK_BYTES) &&
    sizes.reduce((sum, n) => sum + n, 0) <= RECOVERY_MAX_BYTES
}

/** The caller owns local seal, store identity and capability lifetime checks
 * through cancelled(). A host refusal never permits a fallback. Do not retain
 * part buffers or the partially decoded body after a refused result. */
export async function restoreRecoveryStream(
  docId: string,
  status: () => Promise<RecoveryStatus>,
  reader: RecoveryPartReader,
  cancelled: () => boolean,
): Promise<StreamRestoreResult> {
  const refuse = (reason: string): StreamRestoreResult => ({ kind: 'refused', reason })
  try {
    if (cancelled()) return refuse('cancelled')
    const initial = await status()
    if (cancelled()) return refuse('cancelled')
    if (!initial.ok) return refuse(initial.reason)
    if (initial.generation === null && initial.sizes === null) return { kind: 'absent' }
    if (typeof initial.generation !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(initial.generation) ||
        !validSizes(initial.sizes)) return refuse('unsupported manifest')
    const generation = initial.generation, sizes = [...initial.sizes]
    const decoder = new RecoveryEnvelopeDecoder()
    for (let i = 0; i < sizes.length; i++) {
      if (cancelled()) return refuse('cancelled')
      const part = await reader.readPart(generation, i, sizes[i])
      if (cancelled()) return refuse('cancelled')
      if (!part.ok) return refuse(part.reason)
      if (!(part.bytes instanceof Uint8Array) || part.bytes.byteLength !== sizes[i])
        return refuse('invalid part length')
      if (!decoder.push(part.bytes)) return refuse('invalid envelope')
    }
    if (cancelled()) return refuse('cancelled')
    // Check host authority again even after the last successful part.
    // Check before joining the full inner JSON to avoid that allocation
    // on a stale/refused generation.
    const final = await status()
    if (cancelled()) return refuse('cancelled')
    if (!final.ok) return refuse(final.reason)
    if (final.generation !== generation || !validSizes(final.sizes) ||
        final.sizes.length !== sizes.length || final.sizes.some((n, i) => n !== sizes[i]))
      return refuse('changed generation')
    const decoded = decoder.finish()
    if (decoded.kind !== 'snapshot') return refuse(decoded.kind)
    if (cancelled()) return refuse('cancelled')
    if (decoded.snapshot.docId !== docId) return refuse('document mismatch')
    return decoded
  } catch { return refuse('stream unavailable') }
}
