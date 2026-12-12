#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Matched eager/deferred recovery write comparison in fresh browser profiles.
process.env.BENTO_RECOVERY_COMPARE = 'write-encoding'
await import('./test-recovery-codec-benchmark.mjs')
