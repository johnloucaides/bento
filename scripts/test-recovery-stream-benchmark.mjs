#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Matched assembled/streamed autosave restore in separate Chromium profiles.
process.env.BENTO_RECOVERY_COMPARE = 'stream'
await import('./test-recovery-codec-benchmark.mjs')
