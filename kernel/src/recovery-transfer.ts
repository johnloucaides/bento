// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Transport-neutral client for the experimental host protocol. No production
// transport advertises this yet. The caller owns negotiation, capture, and
// cross-tab seal coordination. No automatic fallback or conflict retry.
import type { RecoveryChunkBase, RecoveryChunkPlan } from './recovery-chunks.ts'

type Reply = { ok: false; reason: string } | { ok: true }
type BeginReply = { ok: false; reason: string } | { ok: true; tx: string; size: number }
type CommitReply = { ok: false; reason: string } | { ok: true; generation: string }
export interface RecoveryChunkTransport {
  begin(expected: string | null, parts: RecoveryChunkPlan['parts']): Promise<BeginReply>
  stage(tx: string, i: number, bytes: Uint8Array): Promise<Reply>
  commit(tx: string): Promise<CommitReply>
  abort(tx: string): Promise<Reply>
}
export type RecoveryTransferResult =
  | { kind: 'stored'; base: RecoveryChunkBase }
  | { kind: 'sealed' | 'conflict' | 'unsupported' | 'refused' | 'unanswered' }

function refused(reason: string): RecoveryTransferResult {
  if (reason === 'sealed') return { kind: 'sealed' }
  if (reason === 'conflict' || reason === 'gone' || reason === 'superseded') return { kind: 'conflict' }
  if (reason === 'unsupported') return { kind: 'unsupported' }
  if (reason === 'timeout') return { kind: 'unanswered' }
  return { kind: 'refused' }
}

/** One generation-bound transfer, with sequential bounded messages. Never
 * report stored until commit acknowledges. Timeout is ambiguous; invalidate
 * the caller's base and probe again before deciding what to do next.
 * A local seal transition cancels staging, but the host must enforce sealing
 * independently to prevent a commit already in flight. */
export async function transferRecoveryChunks(
  transport: RecoveryChunkTransport, plan: RecoveryChunkPlan, sealed: () => boolean,
): Promise<RecoveryTransferResult> {
  if (sealed()) return { kind: 'sealed' }
  let tx: string | undefined
  let committed = false
  try {
    const begun = await transport.begin(plan.expected, plan.parts)
    if (!begun.ok) return refused(begun.reason)
    tx = begun.tx
    if (begun.size !== plan.sizes.reduce((a, b) => a + b, 0)) return { kind: 'refused' }
    const encoder = plan.deferred ? new TextEncoder() : undefined
    for (const index of (plan.deferred ?? plan.fresh).keys()) {
      if (sealed()) return { kind: 'sealed' }
      // Encode only the next captured slice, after the cancellation check.
      // Never materialize a collection of encoded deferred chunks.
      const bytes = plan.deferred ? encoder!.encode(plan.deferred.get(index)!) : plan.fresh.get(index)!
      if (bytes.byteLength !== plan.sizes[index]) return { kind: 'refused' }
      const staged = await transport.stage(tx, index, bytes)
      if (!staged.ok) return refused(staged.reason)
    }
    if (sealed()) return { kind: 'sealed' }
    const result = await transport.commit(tx)
    if (!result.ok) return refused(result.reason)
    committed = true
    if (sealed()) return { kind: 'sealed' }
    return { kind: 'stored', base: plan.accept(result.generation) }
  } catch {
    return { kind: 'unanswered' }
  } finally {
    if (tx && !committed) {
      try { await transport.abort(tx) } catch { /* host expires abandoned staging */ }
    }
  }
}
