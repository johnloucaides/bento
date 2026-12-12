// SPDX-License-Identifier: MIT
// Profile save subphases through actual browser file APIs.
process.env.BENTO_BENCH_PHASE_MEMORY = '1'
process.env.BENTO_BENCH_SAVE_DETAIL = '1'
process.env.BENTO_BENCH_EDITS ??= '30'
await import('./test-slides-large-deck-browser.mjs')
