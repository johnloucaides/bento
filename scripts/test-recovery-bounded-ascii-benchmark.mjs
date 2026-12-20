#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Matched eager/bounded ASCII recovery write comparison in fresh browser profiles.
process.env.BENTO_RECOVERY_COMPARE = 'bounded-ascii'
await import('./test-recovery-codec-benchmark.mjs')
