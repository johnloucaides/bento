#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Matched allocating/direct decode comparison in separate Chromium profiles.
process.env.BENTO_RECOVERY_COMPARE = 'decode'
await import('./test-recovery-codec-benchmark.mjs')
