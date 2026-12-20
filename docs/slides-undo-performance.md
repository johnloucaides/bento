# Large-deck performance — phase 1: undo media sharing

> **Superseded (2026-12-19).** jlbento merged upstream slides 1.3.2, whose
> per-value undo (`slides/src/undodelta.ts`) replaces the snapshot undo this
> document optimised; `slides/src/history.ts` and `scripts/bench-slides-undo.ts`
> were removed. The thumbnail-invalidation, sidebar-windowing and save-streaming
> phases recorded here are unaffected and still shipped. Kept as the record of
> the measurements.
>
> **Per-value undo at large-deck scale (2026-12-19, #87).** Upstream's undo
> indexed the whole deck on every change and copied the document through JSON
> on every undo, and kept 100 steps whatever their size. The index is now kept
> in units and reused where unchanged, `applyBack` copies without re-reading
> media, and the undo and redo stacks share a 384 MiB budget. See
> [the measurements below](#per-value-undo-at-large-deck-scale-87).

_jlbento document: written by John Loucaides for the jlbento fork
([johnloucaides/bento](https://github.com/johnloucaides/bento)); PR and issue
numbers refer to that repository._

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


## Phase 6a — shared slide history records

The recovery transport remains inactive pending seal/legacy/browser gates.
This independent optimization applies to standalone Slides as well as hosted
documents. Undo checkpoints now split slide records from header JSON, and reuse
matching immutable strings from the adjacent checkpoint, looking them up by
slide ID. No reliance on mutable slide object identity. Undo/redo parses fresh
slide objects in the recorded order; non-array slides or malformed asset maps
retain whole-snapshot fallback. Saved document formats and the 100-entry cap
are unchanged.

The updated benchmark supports old, phase1 (media sharing only), and new
(media and slide record sharing) in isolated processes, editing one slide and
the title per checkpoint. Local Node v22.16.0 --experimental-strip-types
--expose-gc, using a transcribed copy of the new codec and benchmark because
the container lacks a full checkout:

| Metric | Phase 1 | Phase 6a |
|---|---:|---:|
| Mean serialized payload per checkpoint | 6,030,976.5 B | 6,029,478.5 B |
| Mean codec time | 6.77 ms | 20.01 ms |
| Retained JS heap after 8 checkpoints | 48,258,160 B | 6,393,744 B |

All eight restores per mode verified title, media, slide count and edited
element coordinate. Retained heap decreased ~86.75% versus phase 1. This is a
memory/time tradeoff: codec time increased ~3x versus phase 1, and all slides
are still serialized transiently. The benchmark does NOT measure browser
memory or end-to-end latency. Next: avoid scanning unchanged slides via verified
mutation boundaries; introduce byte-budgeted eviction without compromising
in-place edit, grouped edit, remote and replace semantics. The store rig
covers 1,487 slides, one edit at a time, distinct record payload (not actual
heap), reordering, isolated restore and undo/redo. Full repo CI pending.

## Phase 6b — incremental capture with detached comparison baseline

The Store owns one latest-capture cache of detached plain slide data and its
serialized record. Checkpoints compare all live slides against that baseline,
using short identity lookups and exact ordered own-data-property comparison.
Unchanged slide records skip JSON.stringify entirely; changed records are
serialized and detached individually. No mutation hints or live mutable
references are trusted. The baseline is replaced each capture and is not
retained per historical entry. Nonplain containers, accessors, custom toJSON,
sparse arrays and unsupported values use conservative serialization; old
snapshot restore and 100-entry cap are unchanged.

Acceptance in the existing Store rig: first capture of 1,487 slides serializes
1,487 records; one nested edit serializes one record; two offscreen edits
serialize two; pure reorder serializes zero. Undo/redo, independent restoration
and fallback behavior are tested. This reduces serialization calls on the
ordinary edit by 99.93%, but still traverses the document's slide metadata.
It adds one detached baseline of containers (immutable strings are shared).
The benchmark compares phase 6a with 6b and reports capture time, retained
heap and slide serialization counts. CI and actual browser qualification
are pending; no measured speedup or heap reduction claimed for this phase.
Next: qualify capture cost and introduce a shared byte-budgeted history policy.

## Phase 6c — shared undo/redo payload budget

The Store enforces both the existing 100-entry cap and a shared estimated
384 MiB history payload budget. The budget counts equal immutable strings
once across both stacks (two bytes per UTF-16 code unit), with per-string,
per-reference and per-entry overhead estimates. It includes asset values,
slide records, document header JSON and view/slide IDs. Reference counts
release the accounting keys on eviction or branch discard; unchanged media
is not charged repeatedly. No media encoding is needed to estimate size.
The limit is an engineering default, not a browser heap measurement or a
promise to bound total page memory; live content, the latest detached capture
baseline, engine internals, transient capture allocations and rendering are
outside this estimate. An explicit constructor budget supports tests.

Evict farthest entries, preserving contiguous reachable history and preferring
the newest capture. A snapshot too large to retain clears its destination
branch rather than leaving a gap; undo can still restore an already-retained
snapshot even when the reverse snapshot is too large for redo. The existing
live identity and document serialization formats remain unchanged. The Store
exposes historyUsage() with estimated bytes, limit, counts and eviction count;
no new UI setting is introduced. The comparison cache is cleared when an
oversized capture is discarded.

Tests cover twelve checkpoints sharing one large asset, unique media
replacement and eviction, contiguous undo/redo, redo discard on a new edit,
oversized forward and reverse captures, resumption after shrinking content,
and the 100-entry combined limit. Qualification pending. Actual browser heap
and performance remain unmeasured. Next: qualify this policy, then optimize
streaming save/export; recovery activation remains separately blocked.

## Phase 7a — eliminate redundant save-time body parsing

The shared kernel serializer previously parsed the complete plaintext document
body to check the preview veto and again to decide the saved title. A generated
JSON object with a canonical first format field identifying a non-envelope Bento
format cannot contain a second format key: JSON.stringify emits unique object
keys. The new internal generated-body decision inspects at most 128 characters
and avoids the full parse for that ordinary case. All ambiguous, reordered,
noncanonical and envelope cases use the original previewAllowed check. Arbitrary
external JSON continues to require that original check. The decision is reused
for preview and title, with a fresh live-seal check before each. No changes to
HTML structure, document JSON layout, output escaping, encryption envelopes,
file permission or write acknowledgement.

The preview rig verifies envelope and live-seal veto, escaped envelope spelling,
reordered fields, ambiguous generated text, and an approximately 141 MB fixture
(1,487 slides and 135 MB assets) with zero JSON.parse calls/characters in the
canonical generated decision. This eliminates up to two full body parses per
ordinary save, not two measured copies of browser heap. CI and real-browser
measurements pending. This first step does not yet stream file output: document
JSON and HTML are still materialized, and the existing Blob/write path remains.
Next: bounded document-body parts, safe shell splice and native streaming/Blob
output, retaining full-string compatibility for legacy hosts and sealed saves.

## Phase 8a — representative packaged-browser benchmark

A deterministic synthetic 1,487-slide deck with 135 distinct valid 500x500
PNG assets (~135 MB encoded media and ~141 MB total document body) boots the
actual packaged Slides shell on loopback. It checks the complete asset set and
decodes a thumbnail image; it performs 30 real keyboard edits by default in
batches of ten, waits for acknowledged standalone IndexedDB recovery after each
batch, and samples CDP retained JS heap, backing storage (where exposed), DOM
nodes and mounted previews after explicit GC. It measures input-to-model round
trip including Playwright overhead (not pure editor handler time), undo and
redo, genuine OPFS sequential save, and validates all saved media and final
coordinate. The report includes recovery and version payload lengths and
native write size/concurrency. Reports print as BENCH JSON and to GitHub's step
summary when available. BENTO_BENCH_EDITS=1000 enables the longer run.

First qualification temporarily runs in the quick tier to obtain a runner
measurement, then the rig should move to full per upstream tier policy. No
actual benchmark result yet; this is not the user's deck or 7 GB machine,
and CDP retained JS heap is not total renderer/system RSS or peak memory.
Standalone recovery remains whole-snapshot; this benchmark exposes that cost
rather than claiming it was removed. The 1,000-edit endurance target and
historical baseline comparison remain separate. Upstream integration PR #25
must qualify and merge before this PR lands.


## Phase 8c — visible endurance measurements

The initial packaged 141 MB / 1,487-slide benchmark passed 30 real edits,
acknowledged recovery, undo/redo, bounded preview DOM and native save integrity
in [CI run 48046616813](https://github.com/johnloucaides/bento/actions/runs/48046616813)
(30.6 s for the rig). The successful-step output was suppressed by the check
runner, so its detailed heap and latency numbers were not recovered from the
job log. Version-retention optimization subsequently passed 49 fresh checks in
[run 48046720582](https://github.com/johnloucaides/bento/actions/runs/48046720582).

The next run defaults to 100 edits (ten batches); full/release sweep config
requests 1,000. A compact BENCH metrics JSON record reports boot, p95
input-to-model round-trip, undo, post-GC heap samples, sampled pre-GC heap,
mounted previews, recovery acknowledgements and logical payload, version
count, and native-write count, bound, elapsed time and saved size. The
check runner displays this record for a successful run of this one rig
and reports its measured process-tree peak when available. Neither sampled
heap nor process-tree peak is a direct measure of renderer-only peak RSS.
The 100-edit qualification is temporarily fast to obtain visible results;
move the rig to full after qualification per upstream timing policy.
No numeric heap or latency target is declared passed yet. The exact user
deck and 7 GB machine remain untested.

### Phase 8c qualification and full-tier promotion

[CI run 48055567444](https://github.com/johnloucaides/bento/actions/runs/48055567444), PR #28, exact tested head f79f974fce270956226bb43c67cf5f7283b8b47c: six fresh checks, zero failures. The packaged rig took 51.7 s; therefore it belongs in the full tier per the upstream 5 s policy. The 1,000-edit sweep override is retained and is not yet qualified.

| Measurement | Result |
|---|---:|
| Document body | 141,197,376 B |
| Real edits / slides | 100 / 1,487 |
| Boot / p95 edit round-trip / undo | 2,084 / 101.3 / 406.5 ms |
| Post-GC heap at boot / edit 100 | 139,866,320 / 150,990,988 B |
| Post-GC heap after native save | 298,968,768 B |
| Maximum sampled pre-GC heap | 571,736,100 B |
| Process-tree peak | 2,152 MiB |
| Maximum mounted previews | 9 |
| Recovery acknowledgements / logical characters | 11 / 1,553,007,984 |
| Maximum recovery acknowledgement | 17.6 ms |
| Versions written | 2 |
| Native save / writes / largest write | 1,642 ms / 1,134 / 262,144 B |

The edit-100 retained heap was 11,124,668 B above boot; the edit-10 sample temporarily reached 289,304,332 B. The separate saved-state sample is higher and must not be confused with steady editing. Logical character counts are not physical disk-write measurements. The synthetic deck, Chromium CI environment and sampled metrics do not establish performance on the original user's 7 GB machine.

### Next measurable optimization: standalone recovery amplification

Preserve recovery and seal invariants. First reconcile the existing incremental recovery transport and its activation blockers rather than create a competing format. Use a durable base plus ordered incremental changes, with atomic checkpoint/compaction, bounded storage, and legacy recovery fallback where compatible. No plaintext persistence for sealed documents; preserve acknowledgement and dirty-state semantics. Qualify corrupt/missing/reordered records, interrupted writes, quota errors, reload, undo/redo, asset replacement/deletion and document switches before enabling. Compare the same 100-edit workload against the 1,553,007,984-character baseline; measure actual logical payload separately from storage size and acknowledgement latency. Proposed first gate: at least 80% fewer logical recovery characters for ordinary metadata-only edits, identical recovered document and exact media, no additional failures. Do not assert a win or activate the new path until measured. Run the 1,000-edit full sweep and retain real-deck/7 GB qualification as outstanding.


## Current upstream head-to-head comparison

Pin nyblnet/bento main a787d6c4a02112484778c6e68d5eed1ab08a1431
and fork 7c306fc19face6de3474516943946ce1d50eb2a8 (qualified #69).
Upstream now has place-by-place delta undo, so original full-snapshot
measurements are not a current upstream comparison.

Run the same deterministic 141 MB real-PNG fixture through each
unmodified packaged editor in a fresh browser subprocess, identical
pinned Playwright Chromium and viewport, 30 actual keyboard edits,
acknowledged recovery every ten, undo/redo, actual OPFS save and exact
saved media/position verification. Production-default capabilities,
no extension opt-in. Compare boot, p95 edit round trip, edit-end
post-GC heap growth, sampled heap and workload process-tree RSS,
mounted previews, logical recovery payloads/acks, save round trip,
native write time, write sizes and count. Distinguish edit-end
from post-save heap. Comparative mode removes only the fork-specific
bounded-preview and bounded-write assertions; all integrity checks
remain, and incomplete runs are explicitly reported as failures.
Both package-lock files match byte-for-byte; upstream is built from
the exact pinned commit, not a substitute or emulated codec. The
fork shell provider's checkout must have identical runtime files
to the pinned fork. Workload samples exclude the final full saved
body verification allocation. Results are one sequential matched
pair, not repeatability or actual user's hardware qualification.

Initial 30-edit comparison in affected CI 48979139517: fork passed,
upstream timed out after the saved-state sample. Fork p95 edit 165.2 ms,
workload process-tree peak 2763 MiB, nine mounted previews; upstream
mounted 1487 previews and completed at least 30 edits, but no complete
latency, RSS or saved-media verification result was returned. Local
sandbox cannot resolve github.com; runner checkout/build required.
Before making a recurring release-tier benchmark, generalize pinned
fork build selection and timeout for longer runs; repeat in reverse
order, then compare 100/1000 edits and separate sync/recovery rigs.
Experimental delta/streaming recovery is disabled in both default
runs and needs its own explicitly labelled comparison. No runtime
changes in this measurement slice.


### B3.1 — incomplete verification retry

Retain the exact saved-media equality and position checks for both
variants. Read the live asset map once, add explicit read/parse/asset
verification phase markers, and raise the bounded 30-edit child limit
from 70 to 110 seconds (still within the quick check's 180-second step
limit when the other work fits). Do not claim that a timeout is a
product failure or that its cause is known. The pin guard explicitly
permits the independent measurement-only #71 files after main integration;
no runtime or build-input change is allowed. Retry CI 48981504941 failed before Chromium: the shallow PR checkout
lacked the pinned fork object. Fetch the exact object from origin when
absent; retain the runtime diff guard. Longer
endurance runs require separately qualified overall step limits.


### B3.3 — completed matched comparison

CI [48982229278](https://github.com/johnloucaides/bento/actions/runs/48982229278),
head 8d155525f5690994910759be7f78a7a3ca038a3b: 7 fresh checks,
zero failures, 4 remaining release checks. Comparison took 121.4 s;
red-on-base replay was not run (outside the affected-check budget).
Both pinned production-default variants completed 30 edits, undo/redo,
recovery, OPFS save and exact saved-media/position verification.
Fixture body 141197376 bytes, media 135146070 characters, 1487 slides.

| Metric | Upstream a787d6c4 | Fork 7c306fc1 |
| --- | ---: | ---: |
| Boot ms | 6657.869 | 2569.160 |
| p95 edit ms | 2402.283 | 150.293 |
| Undo ms | 3910.279 | 464.527 |
| Redo ms | 4908.834 | 450.950 |
| Save round-trip ms | 7488.216 | 3352.317 |
| Workload process-tree peak MiB | 4343 | 2760 |
| Max sampled pre-GC JS heap bytes | 1156427248 | 599435880 |
| Boot retained heap bytes | 157115804 | 139871640 |
| Edit-end retained heap bytes | 158640088 | 148887060 |
| Edit-end retained growth bytes | 1524284 | 9015420 |
| Saved retained heap bytes | 159395164 | 155661160 |
| Mounted previews max | 1487 | 9 |
| Recovery count | 6 | 5 |
| Recovery logical characters | 847095264 | 705912720 |
| Max recovery acknowledgement ms | 4118.9 | 22.4 |
| Versions written | 2 | 2 |
| Native writes | 1 | 1134 |
| Largest native write bytes | 142141582 | 262144 |
| Native write ms | 1313.1 | 2616.2 |
| Saved bytes | 142141582 | 142147470 |

Fork p95 input-to-model round trip was 15.98x faster, sampled
workload RSS 36.45% lower, end-to-end save 55.23% faster, and
mounted previews 99.39% fewer. Upstream had lower edit-end heap growth
and faster native write phase despite a slower overall save. Recovery
logical payload differs partly because acknowledgement counts differ;
this is not a physical disk-write or per-checkpoint efficiency claim.
Recovery acknowledgement timing excludes pre-put serialization.
The standalone production-default path still writes whole snapshots;
experimental hosted delta and streaming capabilities remain disabled.
One sequential pair is not repeatability or attribution to individual
optimizations. 2760 MiB workload peak does not meet the 1500 MiB target;
this full editor workload is distinct from the hosted recovery rig.

Before merging, qualify isolated historical builds (B3.4), move the
comparison to full tier and obtain final review.
Repeat in reverse order and test actual large files and longer endurance
as separate checkpoints. No production change or full release claim.


### B3.4 — exact historical build inputs

Build both variants from fresh detached checkouts of their full pinned
SHAs, independently of the current checkout's shell or runtime paths.
Verify checked-out SHAs and byte-identical pinned slides lockfiles. Reuse
current installed dependencies only if its lock matches; otherwise run
bounded npm ci against the historical fork lock in its isolated checkout
and copy that dependency set to upstream. Fail closed on unequal pinned
locks, checkout, install or build errors; report explicit failed records.
Build both before starting the two sequential browser workloads. No
runtime modifications to either pin. Keep the initial exact-build retry
in fast CI until actual qualification, then move this long rig to full.
Historical dependency installation fallback and longer timeout budget
remain to be exercised if current lock differs. Pin changes must be
explicit; this is a repeatable historical pair, not a moving upstream test.


### B3.5 — detached-build repeat qualified

CI [48984026973](https://github.com/johnloucaides/bento/actions/runs/48984026973),
head 30eaaccc8dc82fd4cfdbe3d92093e3f39c9494d8: 5 fresh checks,
zero failures, 6 remaining release checks. Both exact detached builds
completed the same 30-edit workload; comparison took 103.1 s.

| Metric | Upstream | Fork |
| --- | ---: | ---: |
| Boot ms | 4334.8 | 1929.4 |
| p95 edit ms | 1671.2 | 94.0 |
| Undo ms | 3076.6 | 370.2 |
| Redo ms | 3001.4 | 321.6 |
| Save round-trip ms | 4503.5 | 1951.3 |
| Workload peak MiB | 4474 | 2644 |
| Maximum pre-GC sampled heap bytes | 1156430976 | 571749188 |
| Edit-end retained growth bytes | 1508628 | 9006768 |
| Mounted previews | 1487 | 9 |
| Recovery count | 5 | 4 |
| Recovery logical characters | 705912720 | 564730176 |
| Max recovery acknowledgement ms | 546 | 21.7 |
| Native write ms | 1146.4 | 1382.1 |
| Largest native write bytes | 142141582 | 262144 |

Both saved all assets exactly. Repeat corroborates direction of editor
latency and peak RSS benefits, not stable absolute timings or attribution.
Historical npm ci fallback was not separately exercised. Move rig to full
tier, obtain final CI and review before merge. Next per-operation RSS
profiling should separate boot, edit, recovery wait, undo/redo, and save
windows; overlapping background operations preclude exact attribution.


## B5.2 — operation-window memory profile

CI [48984905117](https://github.com/johnloucaides/bento/actions/runs/48984905117),
head 65f3883bdbb79f770d48ff964a4f3e2e2872225d: 7 fresh checks,
1 cached, zero failures, 5 remaining release checks. The 30-edit
phase-memory browser rig took 29.0 s; promote it to full tier.
All fixture integrity, undo/redo and saved-media assertions passed.

| Window | Peak MiB | Duration ms | Samples |
| --- | ---: | ---: | ---: |
| Boot | 1391 | 3706 | 38 |
| Editing | 1497 | 3635 | 43 |
| Recovery wait | 2008 | 9584 | 102 |
| Heap diagnostics | 1966 | 586 | 11 |
| Undo/redo | 1596 | 1001 | 12 |
| Save | 2741 | 3990 | 42 |

No missed samples. The 100 ms workload-window RSS peak was 2741 MiB;
outer runner's coarser process-tree sample was 2435 MiB, a different
measurement, not a contradiction. RSS includes shared pages and harness
processes, and boundary samples are shared across windows. Background
recovery can overlap editing/save; heap diagnostics include forced GC.
Final full saved-file verification is excluded from the window peak.
No allocation causality or repeatable 1500 MiB compliance is established.

Prioritize native save and recovery, not further thumbnail work. Next
subdivide save around picker, preparation, writable creation, native
writes and completion; identify concurrent recovery or version writes.
Retain security, immutable capture, exact bytes and legacy compatibility.
Then implement a bounded change with matched peak-memory evidence.


## B5.4 — save subphase memory and recovery overlap

CI [48992731998](https://github.com/johnloucaides/bento/actions/runs/48992731998),
head 47530810d65d2676f16a72d7087bafbbeed2ff9a: seven fresh checks,
zero failures, six remaining release checks; 31.7 s rig. Exact saved
media and position, bounded sequential writes, recovery and undo passed.

| Window | Peak MiB | Duration ms | Samples |
| --- | ---: | ---: | ---: |
| Before picker | 1618 | 219.5 | 4 |
| Picker | 1624 | 18.1 | 2 |
| Writable open | 1629 | 18.1 | 2 |
| Native writes | 2524 | 2663.1 | 29 |
| Close | 2214 | 16.5 | 2 |
| Completion | 2768 | 844.8 | 10 |
| Save diagnostics | 2690 | 352.7 | 6 |

No missed samples; two recovery and one version transactions overlapped
save, none pending or aborted at observation. Sampled workload peak
2768 MiB; recovery-wait peak 2164 MiB. Console markers are host-receipt
boundaries, not exact browser allocation attribution. Short windows
have few samples. Save completion includes asynchronous background work;
pre-put serialization is not counted by transaction overlap observations.

Source inspection: Slides schedules a recovery timer on document changes,
including undo/redo, and a separate idle recovery+version checkpoint after
manual save. The kernel shares one captured JSON for a paired checkpoint
but independently initiated checkpoints still serialize and persist full
snapshots. The save queue already structurally copies containers and shares
immutable asset strings; native writes are bounded. Avoid removing recovery
or version history, clearing dirty flags early, or treating a file close as
proof of current-revision durability. Next B5.5: test the contribution of
manual-save checkpoint versus timed autosave via controlled benchmark-only
scheduling, with all eventual recovery and version writes acknowledged;
then consider revision-aware serialization/coalescing of redundant captures
only if exact identity, seal, mutation and failure semantics are preserved.
Do not activate experimental recovery capabilities. Move this qualified rig
to full tier and obtain final review; no production memory reduction yet.


## B5.7 — scheduling-only A/B qualification

CI [48993493994](https://github.com/johnloucaides/bento/actions/runs/48993493994),
head e0ea9accf5515f41e498e11a18378ad4f1ab7563: seven fresh checks,
zero failures, seven remaining release checks; 54.1 s matched rig.
Both schedules used the same 141197376-byte body, 1487 slides, 30 edits,
1134 bounded native writes and 142147470 saved bytes. Exact saved media
and position and full post-close recovery+version acknowledgement passed.

| Metric | Immediate | Drained |
| --- | ---: | ---: |
| Native write peak MiB | 2584 | 2282 |
| Save completion peak MiB | 2700 | 2725 |
| Workload peak MiB | 2711 | 2725 |
| Recovery-wait peak MiB | 2070 | 2201 |
| Native write ms | 2663.4 | 2056.2 |
| Manual save round-trip ms | 3615.5 | 3010.4 |
| Pre-save wait ms | 0.0 | 2629.6 |
| Redo-end to paired checkpoint ms | 3655.9 | 5683.0 |
| Recovery transactions through post-save wait (superseded overlap metric) | 2 | 1 |
| Version transactions through post-save wait (superseded overlap metric) | 1 | 1 |
| Acknowledged recovery count | 5 | 5 |
| Logical recovery characters | 705912720 | 705912720 |
| Version count | 2 | 2 |

No missed samples or observed aborted transactions. Waiting reduced
native-write peak 11.7% but did not reduce total peak, and increased
end-to-end time 55.4%. Reject mandatory pre-save drain as production
policy. One sequential pair, not allocation attribution or proof of
repeatability. Reverse-order repeat remains available. Promote to full.

Next B5.8: isolate the cost of the legacy full-string local checkpoint,
including capture/stringify, recovery put and version add, with the
same immutable large fixture and existing exact wire format. Use fresh
browser contexts, retain paired checkpoint acknowledgment and exact
restoration. Investigate bounded capture that avoids full media encoding
intermediates and unnecessary repeat captures, but retain string-valued
legacy records, independent outcomes, ordering, seal checks and frozen
reader compatibility. No persistent whole-document serialization cache
or new storage schema without separate qualification. A scheduling-only
change is not the memory solution; no new production optimization claimed.

### B5.7a — review correction pending rerun

Codex P2 on 6d6101f correctly identified that the original overlap counter
extended through the paired post-save wait. The original counts above are
not native-save overlap counts. Freeze browser timestamps at first native
close and UI acknowledgement, before the explicit checkpoint wait; report
both interval intersections separately, with pending/aborted status as of
each boundary. Use half-open intervals so a transaction beginning exactly
at close is excluded from native overlap. Continue sampling RSS through
paired checkpoint completion; the previously recorded overall peaks and
latencies remain valid observations. Requalify the corrected counter before
merge, and restore full tier after the fresh run.

### B5.7b — corrected repeat qualified

CI [49005551403](https://github.com/johnloucaides/bento/actions/runs/49005551403), head b7a73a667f505d35ae1ed388f715033bb45e27d9: five fresh checks, zero failures, nine remaining release checks; 60.2 s rig. Both arms acknowledged the full manual pair and passed saved-media/position integrity; no missed samples.

| Metric | Immediate | Drained |
| --- | ---: | ---: |
| Native write peak MiB | 2490 | 2272 |
| Completion peak MiB | 2768 | 2770 |
| Overall peak MiB | 2768 | 2770 |
| Native-close overlap recovery / versions | 1 / 0 | 0 / 0 |
| UI-ack overlap recovery / versions | 2 / 1 | 1 / 1 |
| Pending at UI ack | 1 | 0 |
| Save round-trip ms | 3711.3 | 3302.5 |
| Redo-end to paired checkpoint ms | 3768.7 | 6015.5 |
| Recovery logical characters | 705912720 | 705912720 |

Second pair confirms no overall peak reduction, despite eliminating native-write recovery overlap. Total completion takes 59.6% longer with drain. Reject mandatory wait. Codex review of b7a73a6 completed without findings. Return benchmark to full tier; final CI/review required for updated head. Next isolate full-string capture and storage costs rather than shifting timing.


## B5.10 — isolated local recovery baseline

CI [49007546238](https://github.com/johnloucaides/bento/actions/runs/49007546238),
head 114f4080ee680f492591e2f1667306c53d8854e4: seven fresh checks,
zero failures, three remaining release checks; 3.4 s rig. One capture,
140987690 logical characters; recovery and version each persisted the
same capture and both restored exactly after reload, collab excluded.

| Window | Peak MiB | Duration ms | Samples |
| --- | ---: | ---: | ---: |
| Fixture | 548 | 37.8 | 2 |
| Capture | 907 | 524.8 | 12 |
| Recovery put | 1211 | 268.3 | 7 |
| Between | 1039 | 26.9 | 3 |
| Version add | 1219 | 217.0 | 6 |
| Complete | 1059 | 30.9 | 3 |

Capture 524.8 ms; recovery synchronous put 291.1 ms, acknowledgment
292.3 ms; version synchronous add 239.4 ms, acknowledgment 240.4 ms.
No missed samples. Initial fixture strings are synthetic, not decoded
media; process-tree RSS includes browser/harness and console receipt
boundaries are approximate. Two records total 281975380 logical
characters, not physical disk bytes. Storage windows exceed capture
window peak; avoid claiming allocation causality. Keep short rig fast.
Next compare a compatible bounded capture candidate and measure any
benefit through actual legacy IDB writes. Do not switch default without
matched evidence or change frozen-reader record semantics.

## Per-value undo at large-deck scale (#87)

After the slides 1.3.2 merge (#86), the 141 MB / 1,487-slide benchmark lost
most of what this document's phases had won: `indexDoc` re-encoded every place
of the deck (hundreds of thousands of entries) on each change, `applyBack`
copied the whole document through `JSON.stringify` on each undo, and the stacks
were capped at 100 steps with no regard to size.

What changed (`slides/src/undodelta.ts`, `slides/src/store.ts`):

- The index is kept in units: one for the document's own values, one per slide,
  one per element. `indexDoc(doc, prev)` walks the deck comparing each value with
  what it was (no encoding, no allocation) and takes every unchanged unit from
  `prev`; `fold` skips units two indexes share, with the same visit order. Decks
  whose ids do not keep units apart (a repeated id, an id containing the
  separator, a non-string id) are indexed flat as before.
- `applyBack` copies as the JSON round trip did (no `undefined`, `NaN` as `null`,
  `-0` as `0`) while sharing strings, takes the store's index instead of
  re-indexing, and replaces its per-key linear scans with maps and sets.
- `HistoryBudget` estimates what the undo and redo stacks hold, counting a large
  string once however many steps share it; the store drops the oldest steps
  past `DEFAULT_HISTORY_BYTES` (384 MiB), never the newest of either stack.

`scripts/test-undodelta-incremental.ts` runs the module against a frozen copy of
upstream's (`scripts/lib/undodelta-reference.ts`) on random decks and steps with
others' changes in between, requiring identical places, folds, documents,
inverses, kept and skipped counts.

Store only (Node 22, synthetic 1,487-slide deck of 26,700 elements, 40 × 2 MB
assets; 50 edits, 10 undos, 10 redos, 60 swaps of a 20 MB asset):

| | Before (#86) | After |
|---|---:|---:|
| Edit | 1,373 ms | 52 ms |
| Undo / redo | 3,333 / 3,313 ms | 218 / 219 ms |
| Heap after 60 swaps | +585 MB | +200 MB (at the budget) |

Packaged editor, `scripts/test-slides-large-deck-browser.mjs` (100 edits), one
run each, same machine, back to back:

| | Before #86 (`0b69eab`) | #86 (`8972a2b`) | #87 |
|---|---:|---:|---:|
| Boot | 2,582 ms | 2,565 ms | 2,556 ms |
| Mean edit | 103 ms | 126 ms | 100 ms |
| p95 edit | 134 ms | 145 ms | 134 ms |
| Undo | 484 ms | 1,185 ms | 445 ms |
| Max sampled heap | 732 MB | 1,154 MB | 572 MB |
| Final heap | 158 MB | 272 MB | 148 MB |
| Retained growth | 18 MB | 130 MB | 4 MB |
| Native save writes | 2,307 ms | 2,631 ms | 1,871 ms |

The remaining store cost is a walk over every element per change (no
allocation); removing it needs the editor to report what it changed.
