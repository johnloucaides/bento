// SPDX-License-Identifier: MIT
// Same packaged slides browser rig, with operation-window RSS sampling.
process.env.BENTO_BENCH_PHASE_MEMORY = '1'
process.env.BENTO_BENCH_EDITS ??= '30'
await import('./test-slides-large-deck-browser.mjs')
