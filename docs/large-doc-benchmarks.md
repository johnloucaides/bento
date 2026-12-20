# Large-document benchmarks for dash, spaces and draw

_jlbento document: written for the jlbento fork
([johnloucaides/bento](https://github.com/johnloucaides/bento)); PR and issue
numbers refer to that repository._

The large-deck work (`docs/slides-undo-performance.md`,
`docs/incremental-recovery.md`, `docs/save-body-parts.md`) was measured on
bento/slides only. These rigs give the other three apps the same kind of
measurement, so that porting that work can be shown to help, and so that a
regression in the shared kernel shows up in every app, not just slides.

## The rigs

| App | Rig | Generated document |
| --- | --- | --- |
| bento/dash | `scripts/test-dash-large-doc-browser.mjs` | 33 MB: one table of 150,000 rows (numbers, repeated labels, a 200-character note) |
| bento/spaces | `scripts/test-spaces-large-doc-browser.mjs` | 126 MB: 300 pages of text, 120 embedded 500×500 PNGs in the asset pool (120 MB) |
| bento/draw | `scripts/test-draw-large-doc-browser.mjs` | 21 MB: 20 pages of 2,000 labelled shapes and 1,000 connectors each |
| bento/slides | `scripts/test-slides-large-deck-browser.mjs` (existing) | 141 MB: 1,487 slides, 135 embedded PNGs |

Each rig builds the large document from the app's own starter document (so
the fixture carries every field the build expects), splices it into the
packaged `build:single` shell, and then, in Chromium:

1. boots it, and checks every generated value arrived;
2. makes `BENTO_BENCH_EDITS` edits (default 50) through the app's own commit
   path, waiting for a recovery checkpoint of the whole document after every
   ten;
3. undoes and redoes the last edit;
4. saves with ⌘S to a native (OPFS) file handle, and asserts the write was
   bounded and sequential (more than one write, none over 1 MiB, never two
   at once);
5. reads the saved file back and checks the document and the last edit
   survived.

Assertions are about correctness, not speed. Timings and heap samples are
printed as one `BENCH metrics` line (and to the job summary on CI). The shared
machinery is `scripts/lib/large-doc-browser.mjs`. The rigs run in the full
tier, with 1,000 edits in the release sweep (`scripts/lib/test-tiers.mjs`).

Run one after building that app's single file:

    (cd spaces && npm run build:single)
    node scripts/test-spaces-large-doc-browser.mjs

## Baseline (2026-12-20, `main` at 62aec98, local Chromium, 50 edits)

| Metric | dash | spaces | draw |
| --- | --- | --- | --- |
| Document body | 33.1 MB | 126.4 MB | 21.4 MB |
| Boot | 0.8 s | 1.5 s | 0.7 s |
| p95 edit round trip | 125 ms | 101 ms | 29 ms |
| Undo / redo | 118 / 115 ms | 120 / 122 ms | 31 / 29 ms |
| Save round trip | 0.8 s | 2.3 s | 0.3 s |
| Native writes (max size) | 133 (256 KiB) | 992 (256 KiB) | 88 (256 KiB) |
| JS heap after boot | 41 MB | 130 MB | 51 MB |
| Heap growth over the edits | 4 MB | about 26 MB | 1 MB |
| Heap still held after save | +35 MB | +255 MB | +1 MB |
| Largest recovery ack | 128 ms | 434 ms | 36 ms |

These are single local runs, not CI qualification; treat them as orders of
magnitude. On spaces the heap levels off during editing (156 MB after GC
from edit 20 to edit 100 in a 100-edit run), so the edit phase does not leak.
What stands out is the save: after it, spaces still holds about 255 MB more
than before, roughly two copies of the document. That is worth a look before
or alongside the port.

## Porting the slides work: scope

Which of the six slides-only improvements apply to each app. S is under
about 50 lines, M about 50–300, L more. None of the ports below adds UI text.

| Improvement | dash | spaces | draw |
| --- | --- | --- | --- |
| 1. Undo memory (per-value steps, byte budget) | Mostly done: typed inverse patches with a 24 MB cap. Gap: redo is not counted in the cap (S). | Partly done: images are kept out of undo, but every non-typing edit stores a whole-document string, capped at 24 MB. A per-value rewrite would be L and risky. | Done: per-item deltas, capped at 300 steps and 16 MiB. |
| 2. Incremental thumbnails | No live thumbnails | No live thumbnails | No live thumbnails |
| 3. One capture per checkpoint (`checkpointRecovery`) | Yes, S: `putRecovery` + `addVersion` serialize the workbook twice every 2 min | Yes, S: images encoded twice every 2 min | Yes, S, small win (no images) |
| 4. Cheap recovery-offer comparison | Low: no assets; once per boot | Yes, S–M: the startup check serializes every image | Not now (no images) |
| 5. Lazy version history | Yes, S: the dialog loads every full version to list dates | Yes, S–M: same | No history UI yet; use summaries when one is built |
| 6. Write-back through the bounded writer | Yes, S–M: automatic write-back builds the whole file string | No automatic write-back | No automatic write-back |

Also found in dash, outside the six: the write-back "unchanged?" check
(`dash/src/writeback.ts`) runs a key-sorted stringify of the whole workbook on
every write-back cycle. It probably costs more per edit than any item above.

Suggested order: dash 5, 3, 6 and the write-back check; spaces 3, 5, 4; draw 3.
Each app is its own PR (`docs/PARALLEL-WORK.md`), and each should be measured
with its rig before and after.
