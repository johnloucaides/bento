#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Matched restoration ownership comparison using the qualified codec rig.
// Keep it independently tiered so the initial large qualification can run
// in affected CI without promoting the existing full-tier codec comparison.
process.env.BENTO_RECOVERY_COMPARE = 'ownership'
await import('./test-recovery-codec-benchmark.mjs')
