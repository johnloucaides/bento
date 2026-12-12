#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Matched single/paired retrieval comparison in separate Chromium profiles.
process.env.BENTO_RECOVERY_COMPARE = 'pairs'
await import('./test-recovery-codec-benchmark.mjs')
