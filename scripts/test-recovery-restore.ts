#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { planRecoveryChunks, RECOVERY_CHUNK_BYTES, RECOVERY_MAX_CHUNKS } from '../kernel/src/recovery-chunks.ts'
import type { RecoveryStatus, RecoveryPartReader } from '../kernel/src/docstore.ts'

let failures = 0
let checks = 0
function ok(value: unknown, name: string) {
  checks++
  if (!value) failures++
  console.log((value ? 'ok    ' : 'FAIL  ') + name)
}
const exactRow = 'stream restore reads sequential pinned parts and returns exact snapshot only after final status'
const mod = await import('../kernel/src/recovery-restore.ts').catch(() => null)
if (!mod) {
  ok(false, exactRow)
  process.exit(1)
}
const { restoreRecoveryStream } = mod
const doc = { docId: 'fixture-stream', title: 'stream 🚀', assets: { a: 'X'.repeat(3200001) + '\\\n🚀' } }
const plan = planRecoveryChunks(doc as any, 1797033600000, null)!
const pieces = plan.sizes.map((_, i) => plan.fresh.get(i)!)
const expected = JSON.parse(Buffer.concat(pieces).toString('utf8'))
const generation = 'generation-0001'
const plain = (): RecoveryStatus => ({ ok: true, generation, sizes: [...plan.sizes] })
type Options = {
  initial?: RecoveryStatus
  final?: RecoveryStatus
  failAt?: number
  failReason?: string
  shortAt?: number
  cancelAt?: string
  corruptAt?: number
  docId?: string
}
async function run(options: Options = {}) {
  let cancelled = options.cancelAt === 'before'
  let statusCalls = 0, active = 0, maxActive = 0
  const reads: [string, number, number][] = []
  const status = async (): Promise<RecoveryStatus> => {
    statusCalls++
    await Promise.resolve()
    if (options.cancelAt === (statusCalls === 1 ? 'initial' : 'final')) cancelled = true
    return (statusCalls === 1 ? options.initial : options.final) ?? plain()
  }
  const reader: RecoveryPartReader = {
    async readPart(g, i, size) {
      reads.push([g, i, size])
      active++
      maxActive = Math.max(maxActive, active)
      await Promise.resolve()
      active--
      if (options.cancelAt === 'part:' + i) cancelled = true
      if (options.failAt === i) return { ok: false, reason: options.failReason ?? 'timeout' }
      if (options.shortAt === i) return { ok: true, bytes: pieces[i].subarray(0, -1) }
      if (options.corruptAt === i) return { ok: true, bytes: new Uint8Array(size).fill(255) }
      return { ok: true, bytes: pieces[i] }
    },
  }
  const result = await restoreRecoveryStream(options.docId ?? doc.docId, status, reader, () => cancelled)
  return { result, reads, statusCalls, maxActive }
}
const good = await run()
ok(good.result.kind === 'snapshot' && JSON.stringify(good.result.snapshot) === JSON.stringify(expected) &&
  good.statusCalls === 2 && good.maxActive === 1 && good.reads.length === pieces.length &&
  good.reads.every(([g,i,size], j) => g === generation && i === j && size === plan.sizes[j]), exactRow)
const refused = (x: Awaited<ReturnType<typeof run>>, reason: string) =>
  x.result.kind === 'refused' && x.result.reason === reason && !Object.hasOwn(x.result, 'snapshot')
for (const reason of ['sealed', 'gone', 'timeout', 'recovery file state unknown']) {
  const r = await run({ failAt: 1, failReason: reason })
  ok(refused(r, reason) && r.reads.length === 2 && r.statusCalls === 1,
    'part refusal stops stream without partial result: ' + reason)
}
for (const at of ['before','initial','part:1','final']) {
  const r = await run({ cancelAt: at })
  const count = at === 'before' ? 0 : at === 'initial' ? 0 : at === 'part:1' ? 2 : pieces.length
  ok(refused(r, 'cancelled') && r.reads.length === count, 'cancellation after boundary: ' + at)
}
for (const final of [
  { ok: true, generation: 'replacement-0002', sizes: plan.sizes },
  { ok: true, generation, sizes: [1] },
  { ok: true, generation, sizes: plan.sizes.map((n,i) => i === 0 ? n+1 : n) },
  { ok: true, generation: null, sizes: null },
] as RecoveryStatus[]) {
  const r = await run({ final })
  ok(refused(r, 'changed generation') && r.statusCalls === 2, 'final generation/size mismatch refuses complete stream')
}
const sealed = await run({ final: { ok: false, reason: 'sealed' } })
ok(refused(sealed, 'sealed') && sealed.reads.length === pieces.length, 'final seal refuses even after every part succeeded')
const unknown = await run({ final: { ok: false, reason: 'timeout' } })
ok(refused(unknown, 'timeout'), 'final timeout never authorizes complete snapshot')
const absent = await run({ initial: { ok: true, generation: null, sizes: null } })
ok(absent.result.kind === 'absent' && !absent.reads.length, 'absent host recovery does not request parts')
for (const sizes of [null, [], [-1], [RECOVERY_CHUNK_BYTES + 1], Array(RECOVERY_MAX_CHUNKS + 1).fill(0), Array(100).fill(RECOVERY_CHUNK_BYTES)]) {
  const r = await run({ initial: { ok: true, generation, sizes } })
  ok(refused(r, 'unsupported manifest') && !r.reads.length, 'invalid or legacy manifest refused before any body reads')
}
ok(refused(await run({ shortAt: 1 }), 'invalid part length'), 'part length mismatch rejects partial stream')
ok(refused(await run({ corruptAt: 1 }), 'invalid envelope'), 'malformed UTF-8 refuses stream')
ok(refused(await run({ docId: 'wrong-document' }), 'document mismatch'), 'wrong document identity refuses completed stream')
console.log(checks - failures + '/' + checks + ' checks passed')
process.exit(failures ? 1 : 0)
