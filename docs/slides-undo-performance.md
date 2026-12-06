# Large-deck performance — phase 1: undo media sharing

Reported case: 1,487 slides, 141 MB deck, 135 MB embedded media; about 240 MB
additional memory per edit, browser killed on edit nine on a 7 GB machine.

## Scope

The Slides Store now snapshots JSON metadata and an independent asset dictionary.
Asset values are immutable strings, so neither capture nor restore serializes
them. Undo/redo installs a fresh map, preserving additions, deletions and
replacements even with in-place edits. The live collaboration state is not
snapshotted because the Store already preserves it on restore. The 100-entry
history limit and saved HTML/JSON format are unchanged. Unexpected non-string
asset maps fall back to JSON serialization.

## Reproduce

With the repository's Node 24:

```sh
node --expose-gc scripts/bench-slides-undo.ts
```

The benchmark runs old and new snapshot codecs in separate processes, uses
explicit GC before baseline and after eight checkpoints, and verifies media and
title restoration. The 135 synthetic media strings are not real image files.
This isolates undo payload costs and excludes rendering, sharing, recovery,
file export, and the store's view bookkeeping. It is not a browser benchmark.

Measured 2026-12-06, Linux container, Node v22.16.0 with
`--experimental-strip-types --expose-gc`, synthetic deck 141,032,906 bytes:

| Metric | Old | New | Reduction |
|---|---:|---:|---:|
| Mean serialized bytes/checkpoint | 141,032,902.5 | 6,030,976.5 | 95.72% |
| Mean checkpoint codec time | 593.83 ms | 6.74 ms | 98.87% |
| Retained JS heap for 8 checkpoints | 1,128,264,304 B | 48,259,320 B | 95.72% |

All 16 restore checks (eight per codec, each checking title, assets and slide
count) completed. These isolated measurements meet the proposed 90% bytes,
50% time and 80% retained-heap reduction targets. Timing is machine-dependent.
The actual user's deck is not available for qualification.

The existing `scripts/test-slide-store.ts` regression rig has new cases for
asset replacements/additions/deletions, repeated undo/redo, redo invalidation,
absent vs empty maps, grouped edits and document replacement/live credentials.
Run the existing CI planner, Slides typecheck and single-file build before merge.
The local container could not clone the repository or install dependencies
(network DNS unavailable); full repository tests/build and real-browser
qualification are not claimed here.

## Follow-ups (not part of this change)

- Incremental and virtualized thumbnails.
- Memory-budgeted undo and true deltas; metadata is still serialized each edit.
- Incremental CRDT shadow/diff, preserving offline forks.
- Incremental recovery journal and streaming save.
- Coordinate with PR #2 (change tracking); qualify a real 141 MB deck on 7 GB RAM.
