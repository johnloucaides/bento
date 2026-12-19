# Incremental crash recovery: staged rollout

_jlbento document: written by John Loucaides for the jlbento fork
([johnloucaides/bento](https://github.com/johnloucaides/bento)); PR and issue
numbers refer to that repository._

## Phase 5a (merged PR #7)
Pure payload planner and restore materializer, no persistent storage changes.
For a 141 MB synthetic deck with 135 MB in shared assets, each ordinary
checkpoint plans a new metadata manifest and zero asset writes. An asset
addition/replacement/deletion becomes a per-key delta. Existing autosave and
host paths remain unchanged. This is not a production performance improvement
until the persistence adapter is integrated.

## Phase 5b: atomic persistence and compatibility

### Storage primitive (merged PR #8)
`kernel/src/autosave-journal.ts` provides a separate-database schema and atomic
manifest/asset read, compare-and-swap commit, and scoped purge. It does not
open any database or connect to production autosave. The caller supplies the
separate database, a seal predicate, and the generation of its cached asset
base. Each commit verifies existing keys without reading asset bytes. Unchanged
assets are not written. A competing writer must re-read before retrying; an
aborted transaction leaves the old generation intact. Purge removes even
orphan assets and replaces the manifest with a content-free generation fence.
The fence is retained deliberately to reject stale first writes as well as
stale updates. The storage adapter does not authenticate asset contents against
out-of-band database mutation; it binds normal writers through transactions.

The existing autosave rig tests zero asset puts across eight committed edits,
reopen, two database connections competing for one generation, interruption
after manifest-request success, invalid deltas, sealed reads and queued writes,
scoped purge and orphan cleanup. Fake IndexedDB is not browser disk qualification.

### Activation gates (still open)
- Design a per-app, per-document generation manifest and asset records with
  atomic read/write transactions; do not bump the existing version-1 database
  in place because frozen standalone shells still open that version.
- Establish compatibility policy for old shells reading/writing the same
  docId; never silently suppress or discard a newer recoverable copy.
- Check the seal before any content capture or write, recheck after asynchronous
  boundaries, and serialize purge with in-flight writes. Prove deletion of
  legacy, current, pending, and orphaned plaintext records. Old shells cannot
  purge a new store, so resolve that risk before enabling storage.
- Only report backed-up after transaction completion (not request success);
  abort leaves the previously committed generation intact. Detect conflicting
  writers and bind manifest to the exact asset generation. The pure materializer
  checks keys and types, not stale content at an identical key.
- Keep the host's opaque, per-file recovery protocol and refusal/no-fallback
  behavior unchanged unless a separately negotiated host capability supports
  incremental writes. Never move protected content to the shared origin.
- Test reopen, interrupted commit, concurrent tabs, quota refusal, migration,
  stale assets, malformed records, garbage collection, prune and sealed purge.
- Version-history deduplication and metadata/slide deltas are separate follow-ups.

Do not turn on the journal until those acceptance conditions are met.

## Phase 5c: compatible production checkpoints (this PR)

The standalone version-1 recovery record is a compatibility and security boundary:
older shells read its full JSON and delete that record when sealing. A second
plaintext journal cannot be made safe merely by adding a purge to new shells;
old code is frozen in existing documents. Do not activate the separate journal
for standalone files. A future host-owned journal can hide its internal split
behind the existing per-file recovery get/delete semantics, including purge,
with an explicitly negotiated incremental write capability. This needs host
implementation and cross-version qualification. The extension's current
MAX_VALUE is 64 MiB; a 141 MB recovery value already exceeds that limit.

This PR instead activates a compatible optimization in the Slides editor:
periodic and manual recovery+version checkpoints share one captured content-only
JSON string. Both records keep the original storage format and hold the same
revision even if edits arrive during asynchronous writes. On version-due cycles
this removes one full-deck JSON encoding (roughly 141 MB of output avoided for
the reported deck). Ordinary recovery-only cycles still serialize/write the
complete recovery record. No extra plaintext store or cross-edit cache is added.
IndexedDB acknowledgement now waits for transaction completion, and the write
path rechecks the seal after asynchronous database opening. These checks are not
a proof of cross-tab seal coordination; that remains a separate activation gate.

Before activating true incremental persistence: implement host-owned
compatibility semantics and explicit capability negotiation; cover old shell
get/delete, stale and concurrent writes, host size/quota policy, native browser
transactions, and host isolation. Keep legacy-only fallback on unsupported hosts
and never fall back from a refusing host into shared-origin storage.

## Phase 5d.1: host recovery transaction and purge prerequisite

The extension already owns the file-path partition that frozen shells use
through the existing recovery get/set/delete protocol. Preserve those public
names and existing value formats. Before introducing reused asset/chunk
records, make the host's legacy deletion remove every chunk and transfer
marker of the selected name, including orphaned and incomplete transfers.
The production IndexedDB adapter now executes put, commit, set and delete as
single readwrite transactions; deleting ranges does not retrieve media bytes.
A commit needs a live transfer marker, and a noninitial chunk cannot create a
transfer after deletion. Existing legacy reads and the 64 MiB cap are unchanged.
The autosave rig exercises the real extension adapter with fake IndexedDB,
including concurrent commit/delete, failure rollback and partition isolation.

Remaining host delta work (do not advertise capability until implemented):
1. Add negotiated generation-bound begin/stage/commit operations for recovery
   only, with a bounded chunk budget and explicit conflict/refusal outcomes.
   Bind every staged transfer to the host's current recovery generation,
   including a durable content-free deletion fence. A legacy first-chunk
   request arriving *after* purge cannot be distinguished from a fresh write;
   legacy operations are not proof of cross-tab seal coordination.
2. Reuse immutable media/chunk records without reading or rewriting their
   bytes. Commit manifest references and changes atomically in the same
   path-derived partition. Keep legacy get/delete and full replacement
   semantics; ensure move/carry and GC understand reused records and cannot
   race commit or purge. Do not permit arbitrary paths or member-key deltas.
3. Negotiate capabilities in the current relay and kernel; maintain legacy
   fallback only on unsupported hosts, never on refusal. Raise recovery-only
   limits with quota/resource policy and transfer bounds; leave member-key
   limits intact. Qualify initial 141 MB transfer, warmed metadata-only
   checkpoints, reopening with old shells, abort, purge, quota, move, GC and
   real browser operation before activation.

This prerequisite does not enable host incremental writes or remove the
current 64 MiB recovery cap. No end-to-end incremental persistence performance
is claimed.

## Phase 5d.2: generation-bound host chunk reuse

The extension now has internal recoveryStatus/beginRecovery/stageRecovery/
commitRecovery/abortRecovery functions, not registered in message dispatch.
Status returns generation and ordered chunk lengths, without media. Begin
requires the exact committed generation (including the durable empty fence
left by delete) and a bounded plan of new lengths or old chunk indices.
Stage stores only new chunks; commit atomically publishes their ordered refs
and retires unreferenced records. Only the same trusted file-path partition
can supply reused refs. One pending transfer per path; expiry cancels it.
Legacy reads reconstruct the ordinary opaque byte value; legacy replacement
and deletion remove reusable records and pending state. Move implementation
copies referenced chunks inside the storage transaction and fences the source.
The experimental limit is 256 MiB and 4096 chunks, with existing legacy limits
unchanged. Resource/quota and real browser qualification remain required.

Tests use the actual extension IndexedDB adapter with fake IndexedDB: eight
metadata updates change 32 bytes (64 base64 characters), zero unchanged-media
record reads/writes, legacy byte reconstruction, bounded plan, replacement,
abort, concurrent staging cancellation, deletion fencing, partition isolation,
legacy full replacement and stale staging expiry. This is host-primitive
qualification, not an editor performance measurement.

Before activation: qualify the move/carry and GC races against delta and legacy
writes; prevent stale first legacy writes after seal transitions (the old
protocol cannot distinguish them from a fresh write); negotiate capability and
connect relay/kernel with bounded transfers, stable chunk layout that avoids
serializing unchanged media, conflict handling and explicit unsupported vs
refused semantics. Test actual browser persistence, old clients, and a 141 MB
initial transfer. Do not expose the delta operations before these gates.

## Phase 5d.3a: host lifecycle concurrency and key-only collection

Before exposing the delta protocol, carry rechecks selected manifest and
recorded file hash evidence in the atomic move transaction, rejects a target
with its own committed or pending recovery or deletion fence, and moves the
provenance record with the content. Source deletion cancels pending legacy and
delta transfers. The external filesystem/grant probes remain outside the
transaction; storage changes during those probes invalidate the selection.
GC rechecks selected manifest generations and timestamps before deletion and
preserves a live pending delta. Legacy and reusable chunk orphan sweeps use
key-only scans and recheck references in the mutation transaction, avoiding
loading media to perform cleanup. Legacy head/chunk reads are also transaction
consistent. Tests simulate the lifecycle races with the actual adapter and
fake IndexedDB. Production browser and external filesystem race qualification
are still needed. No relay dispatch, capability or editor activation yet.

Next: capability negotiation and stable chunk layout in the kernel, with
explicit unsupported/refusal/conflict handling; then browser/large-deck
qualification and seal coordination before enabling incremental writes.

## Phase 5d.3b: stable kernel chunk layout and transfer client

The new recovery-chunks.ts plans the exact existing Snapshot wire shape (an
outer JSON object containing a content-only document JSON string). Metadata,
asset keys, and individual asset values occupy separate bounded chunks.
Unchanged asset values reuse their previously acknowledged chunk indices; no
JSON encoding or UTF-8 encoding of those values occurs. Only use a base for
the same document and matching host generation. New/replaced values are
encoded independently, preserving JSON escaping, Unicode, and legacy parsing.
The base retains immutable strings and chunk indices, not encoded media bytes.
The planner rejects unsupported shape and size instead of truncating data.

The transport-neutral recovery-transfer.ts runs one sequential bounded
transfer, checks a supplied seal predicate before each stage/commit, aborts
uncommitted staging, and only returns a new base on successful commit. It
returns distinct conflict, unsupported, refused, unanswered and sealed
outcomes. An ambiguous failure requires re-probing, not automatic fallback.
A seal transition after commit is sent needs independent host protection.
No production host transport is connected or advertised in this PR.

The existing autosave rig integrates the planner/client with the actual
extension IndexedDB adapter (fake IndexedDB), verifying legacy JSON decoding,
Unicode and escapes, reordered/add/remove/replace assets, stale generation,
abort and explicit outcomes. A separate 1,487-slide / approximately 141 MB
fixture verifies the initial bounded plan and under 7 MB changed bytes, with
zero unchanged asset serialization. This is not actual browser disk I/O.

Next: wire a separately negotiated relay/worker/client capability and qualify
it in a packaged browser rig, including 141 MB transfer, quota/refusal and
old-shell reads/purge. Resolve independent host seal authorization and
cross-tab coordination before enabling editor autosave. Version history
checkpoints still require full JSON and remain a separate optimization.

## Phase 5d.3c: negotiated browser transport (experimental, inactive)

The kernel ExtensionBackend now provides a bounded, validated recovery transport.
Selection requires the explicit recovery-delta-v1 capability; the ordinary
store capability, native hosts and MessagePort hosts are not sufficient.
The extension relay converts only bounded new Uint8Array chunks to base64;
all recovery operations go through the existing sender-derived path boundary.
The worker dispatch is fail-closed: production dependencies do not enable the
experimentalRecovery flag, and no page payload can set it. No production host
advertises recovery-delta-v1. The existing recovery get/delete and memberkey
operations remain unchanged.

The webext store rig exercises the real kernel client, actual relay code and
worker dispatch in a simulated message environment with an explicitly opted-in
test adapter. It verifies negotiation, default refusal, sender isolation, initial
and incremental transfer, legacy read/delete, stale generation and bounds.
The real IndexedDB adapter is exercised separately in test-autosave.ts.

Remaining before activation: host-independent seal authorization and cross-tab
coordination (including old-shell writes), packaged browser/extension integration
with real IndexedDB, quota/refusal and initial 141 MB transfer. Integrate the
negotiated client into autosave with generation-cache invalidation, no fallback
after ambiguous or refused writes, and a version-history strategy. No actual
editor recovery improvement is claimed by this phase alone.

## Phase 5d.3d: durable host seal latch (experimental, inactive)

The host has a content-free, per-path monotonic seal latch, committed in the
same IndexedDB transaction as purging recovery manifests, committed chunks,
staged chunks, orphaned reusable records, and transfer markers. Once latched,
legacy get/chunk/put/commit/set and delta status/begin/stage/commit refuse
recovery access; member keys and other paths are unaffected. Delete and GC
cannot remove the latch. Carry checks both source and destination latches.
An experimental worker/relay seal operation accepts only sealed:true and
cannot be enabled by page payload. The production worker remains disabled;
no capability is advertised and no editor calls it. A true announcement
restricts only the sender's trusted path. False announcements cannot unlock.

Tests cover the actual IndexedDB adapter with fake IndexedDB, concurrent
commit and seal, late first legacy chunk and commit, single-message legacy
write, restart, deletion and GC persistence, partition isolation and the
experimental worker dispatch. Transfer client distinguishes sealed refusal.

Activation is still blocked on a reliable, acknowledged seal transition
before writes/encryption UI completion, trusted file evidence including files
sealed by frozen shells or outside the host, and a trusted unseal policy that
cannot be cleared by a stale tab. A latch protects host data only after it
commits; it does not remove browser-origin snapshots or already delivered
plaintext. No unseal mechanism is introduced here, and the test-only signal
is not independent proof of the file's encryption state. Browser and quota
qualification and editor cache integration remain outstanding.

## Phase 5d.3e: negotiated autosave integration (inactive in production)

The shared autosave entry points now select the incremental checkpoint path
only if the existing host explicitly advertises recovery-delta-v1. One page
holds one acknowledged base, scoped to the host object, document identity,
generation and chunk lengths. The client probes before each checkpoint;
unchanged media is reused only on an exact match. An overlap is declined until
the next autosave cycle. Conflicts, refusal, timeout, clear, seal observation
and host changes invalidate the cache; no fallback after a negotiated failure.
The regular unsupported-host path remains unchanged. Capture occurs at one
instant after the host probe; paired version snapshots retain full JSON but
match the same captured revision and are written only after acknowledged delta
recovery. No new persistent browser-origin copy is introduced.

The autosave rig exercises this exact checkpoint entry point with a negotiated
test host backed by the actual extension adapter (fake IndexedDB). It checks
initial and metadata-only transfer, legacy recovery, paired versions, conflict
and ambiguous-commit invalidation, refusal, overlap, clear during probe and
absence of fallback writes. The feature remains disabled by the production
worker and absent capability announcement.

Before production activation: complete acknowledged seal/unseal authorization
and stale-tab coordination, including frozen and external shell writers;
qualify actual browser messaging/IndexedDB and quota with the 141 MB fixture;
review browser-origin version protection and recovery purge races. A local
cancel predicate alone cannot protect an already in-flight host commit. The
new path still encodes all metadata and full version JSON when due. The
standalone/no-host path still writes full recovery snapshots.


## Phase 8b — avoid unnecessary version-history body reads

The standalone and hosted version write path now counts the docId index before
pruning. For at most twenty versions there are zero existing snapshot-body
reads. Above the cap, timestamp/key metadata alone is retained across a value
cursor (the browser must still read each value to obtain its timestamp); scan
and deletion are atomic. Preserve timestamp order and stable ties even after
clock jumps. Sealed and ordinary version deletion use key-only cursors for
both current and legacy database stores. No new DB or schema upgrade.

Regression tests count index calls below and above the cap and verify clock
jump ordering, per-document isolation, and sealed current/legacy key-only
purge. CI pending. For nineteen previous 141 MB versions the removed scan
would have materialized twenty snapshots including the new one (~2.82 GB
logical JSON payload); this is avoided workload, not measured browser heap.
Full version write and listVersions UI still materialize complete bodies.
Standalone recovery remains full snapshots; no activation of experimental
incremental recovery. Above-cap cursor reads remain a separate optimization.

## Phase 8d — avoid bulk recovery reads on subsequent page boot

The per-app migration eligibility check previously loaded every recovery
snapshot via getAll merely to determine whether any row existed. It now uses
one count in a readonly transaction, preserving the existing predicate for
successful reads. If the count fails, migration is skipped rather than risking
copying legacy rows into an unknown target. First migration of an empty target
continues to copy the original records; no schema or record shape changes.
No host protocol, seal policy, migration eligibility success semantics, or
checkpoint cadence changes. The separate experimental journal remains inactive.

The autosave rig starts a fresh process with three existing 4 MB JSON recovery
records and one legacy-only row. It checks one count, zero bulk recovery-body
reads, no legacy migration into the populated target, and exact restoration of
an existing snapshot. The former bulk read would have loaded approximately
12 MB of logical snapshot JSON in this fixture; for three representative
141 MB decks the same avoided operation would involve approximately 423 MB.
These are logical read volumes, not measured browser heap or elapsed time.
Existing first-migration, version retention and seal tests remain required.
CI qualification pending; actual standalone recovery write amplification is
unchanged and the host incremental path remains gated on independent seal
coordination, legacy writers, and real browser/extension qualification.

## Remaining performance roadmap (approved 2026-12-08)

Each turn lands a small independently useful change with a regression, measured
workload reduction, affected CI and applicable packaged-browser qualification.
Do not merge on a failing required check; do not activate the experimental
journal or host capability ahead of compatibility/security gates.

| Turn | Deliverable | Acceptance |
|---|---|---|
| 1 | Qualify and merge PR #30 | Count-only migration eligibility; no bulk body reads |
| 2 | Standalone recovery serialization | Lower transient allocation; exact legacy snapshot shape and content |
| 3 | Recovery scheduling | Avoid redundant checkpoints; no increased crash-recovery window or false acknowledgement |
| 4 | Version history browsing | Avoid retaining twenty full document bodies; exact selected-version restore |
| 5 | Version retention and housekeeping | Reduce unnecessary body reads while preserving age, timestamp and purge semantics |
| 6 | Packaged browser/extension delta qualification | 141 MB initial transfer, incremental checkpoints, actual IndexedDB, quota/refusal and old-shell reads/deletes |
| 7 | Host seal and old-client compatibility | Acknowledged trusted seal transition; no stale-client plaintext resurrection; trusted unseal policy |
| 8 | Activate incremental recovery on qualified hosts | At least 80% fewer logical recovery characters on equivalent 100-edit fixture; no fallback on refusal/ambiguity |
| 9 | Remaining native save allocations | Reduce peak memory; exact output, bounded writes, sealed preview veto |
| 10 | Integrated endurance | 1,000 edits, bounded memory, forced termination/recovery, undo/redo, save/reopen and media integrity |

Proposed targets (not guaranteed): retained heap growth <20 MiB over 100 edits
(before save); p95 edit round-trip <75 ms; process-tree peak <1,500 MiB;
qualified host recovery payload <311 million logical characters per 100 edits
versus 1,553,007,984 on the standalone baseline. Compare like workloads, record
runner and GC methodology, and distinguish logical payload from physical I/O.
The host payload target does not apply automatically to legacy standalone
storage. The original 141 MB deck on a 7 GB machine still needs qualification.
Standalone files must remain offline-capable, portable, and readable by old
shells. Prefer turns 1–5 without requiring a host; split later turns if necessary.

PR #30 initial CI run 48056458034: autosave rig passed (8.9 s), with the new
regression failing on the old base as intended; 57 checks passed, one failed
because the fork lacks the upstream dash-v0.2.0 tag. The old-shell rig now pins
the exact upstream tag commit cc038183dbf79a33bee7fe49d0aa1c23f7224874, verified
against upstream and accessible from the fork. No compatibility assertions
removed. Requalification required before merge.

## Phase 8e.1 — recovery offer comparison without media serialization

PR #30 merged as a361682bb66ae9a1ff82b604245275b60c0254b7 following CI
run 48063540937: 58 fresh checks passed, including the historical dash
compatibility rig and the red-on-base migration regression.

When a standalone slides file opens with a stored snapshot, the recovery
check gates the snapshot and compares its content with the open deck. The old
comparison generated two canonical JSON strings including every embedded
asset. Compare ordinary own-data string asset maps directly (exact key/value
equality, no hashing or persistent cache), and canonicalize only the remaining
metadata with the original property-order-independent semantics. Unusual asset
shapes fall back to the original full-key comparison. Absent and empty maps
remain distinct; changed media and changed metadata still offer recovery.
No recovery record, seal, persistence, or checkpoint scheduling changes.

The existing slides restore-gate rig checks equivalence against the original
comparator, unusual shapes, key order, additions/removals/replacements, and
135 million media characters per deck. Instrumented JSON.stringify output
must total less than 1 million characters for that fixture instead of encoding
270 million media characters. This is an avoided serialization workload, not
measured peak browser memory; strings may still be compared or flattened by
the engine, and snapshot parsing/gating still costs memory. CI and packaged
browser qualification pending. This is the first part of roadmap turn 2;
standalone checkpoint capture itself still produces a full legacy JSON string.

## Phase 8e.2 — skip capture when local storage cannot accept it

PR #31 merged as 84ec3e531748f03c1cdca42df7e9ff44acd9c403 after CI run
48071366710: 33 fresh checks passed, including restore-gate red-on-base rows
for media serialization and editor wiring, and packaged slides browser save.

A successful standalone checkpoint must still produce one complete JSON string
for the frozen version-1 reader. Splitting into strings is not inherently a
memory optimization. A local Node 22.16.0 synthetic experiment used 1,487 slides
with 4,000-character notes and 135 separately materialized base64 strings of
1 million characters each, excluding collab. Each strategy ran in a fresh
process twice with explicit GC before capture and Buffer.from(json) afterwards
as a proxy for a consumer materializing the entire string (not IndexedDB).
All produced 140,987,529 characters. Native stringify allocated about 147 MB
of JS heap after capture; stringify metadata and the asset map separately
allocated about 147 MB before consumer materialization and 152 MB after;
joining independently quoted assets allocated about 287–288 MB. Peak process
RSS was 435–446 MiB (native), 454–466 MiB (separate map), and 571–574 MiB
(joined parts). Native capture took 515–544 ms; timing is illustrative only.
Keep native stringify rather than introduce a speculative split serializer.
These results are local isolated Node observations, not renderer or browser I/O
measurements. No successful-checkpoint memory win is claimed.

The actual change avoids full-document capture when IndexedDB is absent or
when the page's existing cached database-open result has already failed.
It does not add an await before capture on a usable or still-opening database.
Standalone recovery and paired checkpoints continue to report false when
storage cannot accept them; local-only version writes remain best effort.
Host recovery must still capture and write even when local storage is missing,
including paired checkpoints. The experimental incremental path remains inactive.
Two isolated autosave rig cases simulate missing IndexedDB and a previously
observed open denial, instrument full-document stringify calls, and require
zero captures for three local-only requests and exact successful host recovery.
For a representative 141 MB deck, three such futile calls would have generated
about 423 MB of logical JSON; the new path generates none. CI pending.
This closes the conservative serializer investigation but does not reduce
successful standalone writes. Next: checkpoint scheduling and version browsing;
keep the full endurance and host security gates outstanding.

## Phase 8f — scheduling review and lazy version history (turns 3–4)

PR #33 merged as 0bf6d2869db7b4a0e9f4a2c6b8f7820f8f6b66e1 following
CI run 48082980723: 50 fresh checks passed, including six red-on-base
capture regression rows and packaged slides save browser.

Turn 3 review: slides already debounces document edits by 2.5 seconds and
cancels pending autosave after a successful current manual save, but not
on failure, cancellation, or newer edits. Manual saves intentionally retain
a version. Do not add a cross-checkpoint in-memory revision cache that can
claim recovery still exists after another tab or a frozen shell overwrites
or clears it. Defer further scheduling reductions until a generation-aware
storage contract or a measured redundant-work case can prove the same
crash-recovery guarantees. No cadence change or payload saving claimed.

Turn 4: the slides history dialog and disk-reload version timestamp check
now request small summaries (numeric primary key and timestamp) rather than
retaining the complete version timeline. Selected restore fetches exactly one
record by key, checks docId and seal, then runs the existing restore gate.
Deleted/pruned rows do not substitute another version. The dialog discards
an asynchronous restore if closed, the document object has changed, or a
seal is active. No new storage, index, or migration; other apps retain the
existing full-list API. Version-1 cursors still deserialize values to obtain
timestamps, so this avoids retained bodies, not all database I/O. Twenty
141 MB versions would otherwise expose about 2.82 GB of logical JSON to the
list's retained objects; actual heap reduction is unmeasured. The rig checks
20 one-MB bodies against the old ordering and exact selected read, cross-doc
and missing keys, purge, and seal refusal; packaged browser rig exercises
manual save then history selection. Qualification pending. Next: qualify
and merge this slice, then version housekeeping or a demonstrably safe
scheduling improvement. Host incremental and full endurance gates remain.

## Phase 8g — atomic version retention (turn 5)

PR #34 merged as cc9f37b34b50d9bffdb91d397ac0d1163bf5b763 after
CI run 48239679553 (5 fresh, 37 cached passes, zero failures). Dedicated
packaged recovery/history browser rig passed in 10.2 seconds; the selected
key read assertion failed on base and passed on head. Restore the rig to
full tier under the existing >5 s policy, retaining all assertions.

Version capture formerly committed the insert, then started another
readwrite transaction for count and eviction. The new path adds, counts,
and if necessary scans/evicts in one transaction. The expected number of
readwrite transactions per successful version checkpoint drops from two to
one (50% fewer); recovery and version history remain independent. The
same timestamp order and stable primary-key ties apply, including clock
jumps. Below the cap no existing body cursor is opened. Above it the
legacy schema still requires reading values; no new plaintext store or
index and no elimination of body reads is claimed. Abort rolls back the
insertion and evictions together. Local seal checks occur before insertion
and throughout callbacks; this is not a cross-tab or old-shell seal fence.
Older shells can still insert using their original two-transaction path.

Regression coverage instruments readwrite transactions, aborts after an
eviction request succeeds, checks every preexisting version is retained,
and verifies concurrent inserts retain the newest twenty without affecting
another document. Existing clock jump, sealed purge, version summary and
recovery tests remain. Qualification pending. Next: real browser/extension
qualification of the existing experimental host delta path; preserve all
seal/compatibility gates and do not enable production capability prematurely.
Age-based global housekeeping and above-cap reads remain follow-ups;
version-1 has no timestamp index and primary keys alone cannot replace age
ordering. Do not silently weaken retention or add a new plaintext database.

## Phase 8h.1 — real-browser storage qualification (turn 6, first slice)

PR #35 merged as 849ac72c667f3fdde5a9c7abcbcaf199dad4e1b7 after CI
run 48240142999: 22 fresh passes, including the autosave rig (11.1 s) and
packaged slides save (12.2 s). Red-on-base replay was beyond the quick
check's time budget; no claim of a fresh baseline replay.

The new scripts/test-recovery-idb-browser.mjs bundles the existing production
chunk planner, transfer client and extension host storage adapter into an
isolated Chromium page. It uses real IndexedDB, not fake-indexeddb, and a
test-only direct transport. Network requests outside the fixture are denied.
It tests initial commit, a metadata edit with less than 20% of initial
logical staged bytes, bounded chunks, a real staging transaction abort,
unchanged prior generation after abort, independent partition and exact
legacy get/chunk reconstruction after page reload. Report transfer bytes,
stage count, maximum chunk and elapsed transfer time, not physical disk I/O.
The quick fixture has 1.2 million asset characters; BENTO_RECOVERY_LARGE=1
uses 135 million asset characters plus 1,487 slide metadata entries, around
141 MB logical payload, selected automatically by the full sweep. Synthetic
strings are transport fixtures, not decoded images. CI qualification pending.

This is not a packaged slides app, an installed extension, a relay/worker
messaging test, real disk-quota exhaustion, a frozen-shell executable test,
or proof of trusted seal coordination. Next slices: execute the large row,
then qualify the actual extension message path with a test-only capability
and local fixture; exercise old shell reads/deletes, quota/refusal and stale
clients; integrate a 100-edit comparison using the same large-deck fixture.
Production recovery-delta advertisement remains off. Do not merge an
activation change before trusted host seal/unseal, compatibility, and browser
qualification gates are closed. The standalone path still writes full JSON.

### Phase 8h.1 qualification update

Small Chromium fixture passed in CI run 48286341525 (7 fresh checks, no
failures; recovery rig 2.1 s). The quick step now explicitly selects the
141 MB fixture for this PR's qualification, rather than waiting for a local
release sweep. The runner prints only validated, bounded numeric transfer
measurements from this named rig (including process-tree peak if available).
The rig also checks ordinary legacy remove after reload, leaving only the
generation fence in its isolated database. Large fixture and delete
qualification remain pending. Return the large rig to the full tier after
observing its cost; no production activation or release is attempted.

## Phase 8h.2 — installed-extension browser qualification

PR #36 merged as 018b6e599e67f084c40e7877afd43f375d5b40ac after
CI 48287550824 (6 fresh, 1 cached, zero failures). Large Chromium IDB
rig took 8.0s. Initial transfer 141,000,058 logical bytes, 278 stages,
1,985ms; metadata edit 5,995,528 logical bytes, 143 stages, 362.4ms;
maximum stage 1,048,576 bytes; process-tree peak 1,223 MiB. Reduction
95.75% for a single edit, not the integrated 100-edit workload. Real
transaction abort, exact legacy read after reload and delete passed.
The large rig returns to full tier per the existing timing policy.

The new installed-extension rig uses Playwright Chromium, a temporary
profile, an unpacked copy of the actual extension, two synthetic local
files and bundled production kernel clients. It opts in only in the
copied worker dependency and copied page capability advertisement;
no production code, permission or security check is changed. The ordinary
browser extension file-access setting is enabled only in the disposable
profile. It exercises real page-world messages, isolated relay, runtime
JSON/base64 messaging, worker sender-derived partition dispatch, extension
IndexedDB, negotiated initial and incremental recovery, independent local
file partitions, and ordinary reader/delete after reload. Network is
restricted to local fixtures; the profile is destroyed on completion.
Initial fixture has 4 million asset characters. CI qualification pending,
including confirmation that the runner supports the extension file-access
setting. Not a packaged editor, frozen old executable, full-size extension
transfer, quota exhaustion, or trusted seal-transition test. Production
advertisement and worker opt-in remain disabled. Next: qualify this rig,
then scale to the 141 MB fixture and test actual refusal/reload behavior;
continue independent host seal and old-client compatibility work before
activation.

## Phase 8h.3 — full-size installed-extension transfer

PR #37 merged as 6cd8a62aa2fde6a34b88eab5beb51608e70a853a after CI
48288132270 (7 fresh checks, zero failures). Installed-extension rig
passed in 3.9s on the initial 4 MB fixture, including file permission
setup in the disposable profile, partition scope, and ordinary reader
and deletion after reload. Successful-step counters were not printed.

The same installed-extension rig now supports BENTO_RECOVERY_LARGE=1,
selected explicitly in quick CI for qualification. The fixture contains
135 distinct one-million-character synthetic assets and 1,487 metadata
entries with 4,000-character notes, matching the scale of the direct
141 MB browser test. Measure staged logical bytes, number of stage
messages, maximum chunk and elapsed transfer time; the runner prints
validated bounded counters from the named rig and available process-tree
peak. Require <20% of initial staged bytes on a metadata edit. Restore
only after page reload to avoid unnecessarily retaining the capture
plans while parsing the full legacy body; verify every asset, slide ID,
note, document identity and exclusion of collaboration state, then delete
using ordinary recovery API. Both document partitions remain checked.
These are synthetic payloads, not a packaged slides editor; staged bytes
exclude runtime base64 overhead and physical disk I/O. Full-size result
pending. No production changes. Next: qualify this head, return expensive
rig to full tier if warranted, then test quota/refusal and old-client
compatibility before host seal/unseal and activation decisions.

## Phase 8h.4 — installed-extension refusal and memory qualification gap

PR #38 merged as 3d83c98266d6f0eef5100ed99675e5119f550a33 after CI
48288620639 (7 fresh passes, no failures). Installed extension large fixture
passed in 10.3s. Initial staged bytes 141,000,040 / 278 stages / 3,472.2ms;
metadata edit 5,995,501 / 143 stages / 433.6ms; maximum stage 1,048,576
bytes. Reduction 95.75% for one metadata-only checkpoint. Full exact
restore, partition scope and ordinary deletion passed. Process-tree peak
2,411 MiB exceeds the proposed 1,500 MiB target and the direct-storage rig's
1,223 MiB. Keep this as an open performance gate: profile capture, relay
base64 conversion, worker storage and full-body restore separately, then
repeat on a comparable integrated editor workload. Do not infer which phase
causes the peak from these aggregate measurements.

The installed-extension rig now verifies host configured size refusal without
allocating an oversized body, plus deterministic QuotaExceededError injection
at the disposable worker's real IDBObjectStore.put boundary. The transport
must report refusal rather than success, leave the committed generation
unchanged, and restore the previous exact body after reload. This is not
actual disk quota exhaustion, which remains a separate browser test. No
production source or storage flags change. Small fixture in quick CI;
BENTO_RECOVERY_LARGE=1 retains all assertions in the full sweep. CI pending.
Next: frozen-shell executable qualification and actual quota-limited browser
behavior; then trusted seal/unseal coordination. Production still disabled.


## Phase 8h.5 — historical recovery client compatibility

PR #39 merged as dff03c75d436622c2e02be66ff3cf1c475dee8e9 after CI
48289159249 (6 fresh and 1 cached passes; zero failures). Installed-extension
rig took 2.5s, including configured limit refusal and deterministic injected
QuotaExceededError, prior generation preservation, exact restore. Small
fixture: 4,002,835 initial staged bytes, 2,720 incremental bytes.
Actual quota exhaustion and the combined large sweep remain outstanding.

Pin the pre-delta client to commit 1d063726da1e38753080785bca80edd2eef2b631
(bento/slides 1.2.12-era source). Build its actual unmodified kernel/src/docstore.ts
in the browser rig from git show, using the repository's CI-only shallowFetch
helper if needed. Never substitute the current client or skip missing history.
After the current client commits recovery and refusal checks complete, reload
the same fixture path with only the historical client. Require exact recovery
of every media asset, metadata and document identity through its real getJSON,
then delete via its actual legacy API. Write a small multi-chunk full snapshot
using old setJSON, switch back to the current client, verify exact content
and establish a new incremental generation with no reused legacy references.
The small legacy full write does not change or qualify the 64 MiB legacy write
cap. This exercises actual historical recovery transport source, NOT the entire
old packaged slides editor, old autosave lifecycle or old seal behavior. No
production changes. Quick small fixture and full-sized sweep retained.
Qualification pending. Next: old packaged editor and host seal transition,
actual quota-limited behavior and integrated memory profiling; activation
remains disabled.

## Phase 8h.6 — historical packaged editor recovery lifecycle

PR #40 merged as d9ffd6fd98d04f0325bca3f6bd700b89d599f51c after CI
48289795108: six fresh checks passed, including the 4.4s installed-extension
historical-client rig. The old client read and deleted the incremental
snapshot, and the current client read the old full write and established
a new generation. The full-size combined sweep is still outstanding.

Extend the installed-extension rig with BENTO_RECOVERY_FROZEN=1. Extract
pinned historical source 1d063726da1e38753080785bca80edd2eef2b631 into a
separate temporary tree; compare lockfile package entries (excluding the
root metadata), copy the installed dependencies into the isolated tree,
and run the historical build:single. This is a reconstructed historical
packaged editor, not the original signed release bytes. Use its actual
starter document, persist its identity into the normal embedded document
block, seed a new incremental recovery at that same local path, then
reopen the old shell. Require the visible Restore button to recover the
new title and retain the docId. Edit through the old UI, observe a
successful host response to the old editor's own debounced checkpoint,
and verify the exact resulting identity/title using the current client.
The old source and production extension are untouched. CI explicitly
runs the historical-editor slice; review its cost before tier adjustment.
This tests the unsealed editor lifecycle only. The old sealed lifecycle,
trusted host seal/unseal authority, stale clients, real quota exhaustion,
integrated memory profiling and production activation gates remain open.
Qualification pending.

## Phase 8i.1 — host-observed encrypted save (turn 7)

PR #41 merged as 70bfdec12aa55145df4c7432496c73be5a62685e after CI
48291713254 (7 fresh passes, zero failures; historical packaged editor
rig 18.2s). Historical lock entries matched exactly; 12 later-only tooling
packages were excluded from the isolated dependency copy. Real Restore,
UI edit and acknowledged legacy autosave passed. Historical editor is a
reconstructed package, not signed release bytes. The expensive historical
build and large extension fixture remain in the full sweep.

First host observation slice: when recordSaved is called with the bytes
of a successful host-mediated save, the experimental dependency path
recognizes a bento/enc marker in the embedded document block and atomically
records the saved block hash, latches the recovery seal, and purges all
committed and staged recovery payloads for that partition. No credentials
or plaintext decryption; a later plain save never removes the latch. The
marker is a conservative restriction signal, not a cryptographic proof
of encryption or authority to unseal. Ordinary production dependencies
remain unchanged. The existing real-IDB and host unit rigs verify purge,
late commit refusal, legacy writes refused, scoped member key and other
partition preservation, no unseal by later plaintext. CI pending.

This does NOT yet establish an acknowledged host seal transition: the
existing worker noteSaved call is asynchronous and swallows failures;
the file write can complete before the latch transaction. External/native
picker saves and preexisting encrypted files are not covered. Next design
slice: serialize or fence the host save transition before exposing a
successful acknowledgement, explicitly distinguish disk write success from
recovery seal failure, and independently observe current file state where
possible without rereading a large body on every chunk. Old shells cannot
reliably signal encryption intent and the host cannot infer trusted unseal
from page messages or plaintext saves. Browser-origin recovery/version
records require a separate policy and qualification. Do not activate
production recovery-delta capability until these gates are closed. No
production unseal or capability change in this PR.


## Phase 8i.2 — acknowledged host pre-write recovery seal

PR #42 merged as bdf542856df5a92963f2903d7843507bdaf32f2b after CI
48296235708 (19 fresh checks, zero failures; four unit and one real
Chromium IDB assertion red on base and green on head).

For experimental host-mediated writes, resolve the authorized destination
first, then recognize the existing embedded encrypted-envelope marker,
await the durable atomic recovery seal/purge, and only then open the file
writer or begin the Downloads write. A seal transaction failure refuses
the write with recoverySeal: failed and no native retry instruction. A
subsequent disk-write failure retains the conservative latch. Plaintext
saves do not clear it. Both regular and served-document worker write
dispatches supply the worker-owned dependency; no page message can
enable the capability. Ordinary production behavior remains unchanged.
The successful-write hash is still recorded after writing, separately
from this precondition; its failure does not invalidate the already
committed seal. Unit tests exercise actual worker write logic with
disposable fake grants and storage, including ordering, refusal, disk
failure and disabled production path. CI pending.

Limitations: the filesystem and IndexedDB do not form a distributed
transaction. Failed encrypted writes may leave an unencrypted file
with recovery disabled; a deliberate trusted unseal policy is still
required. An earlier or later plaintext file write is not prevented by
the recovery latch: this change protects host recovery, not the file
against stale concurrent saves. Native picker/external writes, existing
encrypted files, browser-origin recovery/history, and end-to-end browser
save/error reporting are unqualified. Next: qualify actual host-mediated
save lifecycle and assess independent observation of existing encrypted
files without full-body reads on every recovery chunk. Production
incremental capability stays disabled.


## Phase 8i.3 — installed-extension encrypted host save

PR #43 merged as d0bd33194cff4ed8322ce54d28bc5fb19309a278 after CI
48428981924: 17 fresh passes, zero failures; six behavior and two
dispatch regressions red on base and green on head.

Add BENTO_RECOVERY_SAVE=1 to the installed-extension browser rig. In a
disposable profile configure named downloads into the temporary fixture
tree; verify the real browser download destination with a probe before
exercising the ordinary host destination resolution. Do not synthesize
file grants or replace the writer. Use a valid password-format AES-GCM
envelope over synthetic content. Seed committed and staged recovery,
retain a historical client on the same local fixture, then save via the
actual page bridge handle. Require exact encrypted file bytes, refusal of
late historical recovery writes and of the staged commit. For a second
fixture inject a seal-transaction error at the real worker IDB put
boundary; require the page bridge to report failure, unchanged disk
bytes and preserved committed recovery generation/content. CI explicitly
enables this row, and the full sweep retains it. Qualification pending.

Scope: actual extension messaging and download-backed host writes of
synthetic fixtures, not the packaged editor's encryption UI or native
file-picker/other grant doors. The injected failure is not real quota
exhaustion. No production opt-in. External/preexisting encrypted file
observation, trusted unseal, stale concurrent file writes and browser-origin
plaintext cleanup remain separate activation gates.


## Phase 8i.4 — bounded external seal observation primitive

PR #44 merged as 2818f7233fe8a5efead25c3df83889e36417d8b7 after CI
48466936502 (7 fresh passes, zero failures; installed-extension save
rig 7.9s, peak process-tree 1334 MiB for the small fixture). Verified
named overwrite in disposable Chromium, genuine encrypted envelope,
historical and staged recovery refusal, and failure preservation.
The expensive save scenario returns to the full sweep.

Introduce an experimental host-owned streaming observation primitive.
Recognize the canonical bento/enc format marker near the beginning of
the embedded document block, with a 64 KiB retained-prefix budget;
cancel the remainder as soon as positive evidence is obtained or the
budget is reached. This avoids full-body JSON parsing, hashing and
retention during a positive observation. Positive evidence invokes the
existing monotonic atomic seal/purge. Unknown, plaintext-looking,
noncanonical and unavailable responses never clear a latch. Tests use
synthetic streams, including a marker split across chunks and a bounded
inconclusive stream, and verify scoped storage behavior. CI pending.

This is a positive-evidence primitive, not a complete format parser or
a proof of encryption validity. It is not yet wired into worker file
fetch or recovery dispatch. The browser may buffer data beyond the
retained prefix; measure real file fetch behavior before claiming
physical I/O savings. Next: independently read the sender's own file
from the worker, establish a conservative unknown-state policy, and
define observation freshness at recovery read and commit boundaries
without reading every staged chunk. Existing noncanonical shells,
external-write races, stale file saves, unseal and browser-origin
cleanup remain open. Production capability remains disabled.


## Phase 8i.5 — worker boundary observation

PR #45 merged as e95f3a6ff0ff3f20362bb84b8db182d635c515eb after CI
48467467918: 18 fresh and one cached check passed, zero failures.

A separate experimentalFileObservation gate now makes the worker fetch
its own browser-stamped local file with cache:no-store, and inspect a
bounded prefix before status, begin, commit, legacy get/set/commit and
the initial legacy put. Do not repeat the probe for every staged chunk.
Canonical bento/slides, dash, spaces and type format prefixes are
recognized as plain format (not cryptographic proof or full validation).
Positive encrypted evidence latches and purges before dispatch; an
unrecognized or unavailable file refuses the boundary without destroying
the previous committed checkpoint. Later plain evidence never unseals.
Both experimental flags must be enabled by host-owned dependencies.

The unit rig checks probe counts, refusal, preserved previous checkpoint,
purge and scope. The standalone installed-extension observation rig enables the gate
only in its own disposable profile, independent of historical Git sources. Change its
actual disk bytes independently of the open page: unknown refuses commit,
restoring plain reveals the unchanged checkpoint, external encrypted
envelope purges and refuses the staged commit; later plain does not unseal.
No synthetic worker response. CI pending, including Chrome file fetch.

Limitations: file prefix is a conservative format observation rather than
full validation. External file mutation may occur between observation and
publication; file-system and storage transactions are not atomic. No
per-chunk reread means already-running reads/stages are not immediately
interrupted until a boundary observes a change. Unknown read errors can
trigger historical editor origin fallback, and browser-origin plaintext
versions/recovery are outside this gate. Empty/noncanonical shells are
inconclusive. Need determine format coverage, external change/freshness
policy and host trust/unseal policy before activation. Production remains
disabled; no physical I/O claim.

Qualification correction: CI 48468333820 passed all 19 head checks
(including the installed-extension rig in 4.7s) and seven unit rows
failed on base. Browser replay could not reach its new row because
its archived base tree lacks the pinned historical Git commit. Separate
the new observation scenario into test-recovery-observation-browser.mjs;
leave the existing historical harness unchanged and register both rigs.
The independent browser rig must fail on the actual unknown-state
refusal assertion on base, not a missing historical dependency.


## Phase 8i.6 — refresh evidence after pending carry

PR #46 merged as 1c376cc3c85ac446cfad062086ab87d1e156741d after CI
48468820081 (19 fresh passes, seven unit and one installed-browser
regression red on base and green on head; independent browser rig 2.4s).

The first operation for a path may wait on the moved-document carry
decision (file hashing, old grants and storage mutation). A plain-format
observation that began before that decision settled is no longer fresh
enough to dispatch a recovery boundary. Reobserve after the carry
settles, including concurrent first requests sharing the same promise.
Capture completion before the asynchronous first probe, not afterward.
Positive encryption still seals before dispatch; inconclusive evidence
refuses. Once carry has settled, ordinary boundaries retain one bounded
probe; chunks retain no additional probes.

Unit tests exercise external encrypted and unknown replacement during
carry, concurrent first boundaries, and probe counts. CI pending.
This closes one known observation-to-dispatch delay, not arbitrary
external mutation between the final observation and IDB commit.
Carry itself may have moved recovery before reobservation; no claim
that filesystem and IDB are atomically coordinated. Next: define a
host-owned freshness/serialization policy for concurrent host writes,
external changes and active recovery reads; evaluate canonical prefix
coverage and stale browser-origin fallback. Production remains off.


## Phase 8i.7 — coordinated host writes and recovery

PR #47 merged as aa0257905927e788c02b0078bacd0fc880107403 after CI
48469816686 (16 fresh passes, zero failures; six regression rows red
on base and green on head).

A separately opt-in experimentalHostWriteCoordination flag serializes
host writes and recovery store dispatch on the same browser-stamped
path and worker-owned dependency instance. Different paths remain
independent. The queue spans destination resolution, seal preparation,
actual write, and the best-effort saved-hash update. A refused or failed
operation releases the queue. Coordinated plaintext/non-envelope writes
are refused for an already latched path, including a stale save queued
behind an encrypted save; no page input may authorize unsealing.
Encrypted writes still require the existing durable seal precondition.
The normal production path and the prior separately opt-in rigs are
unchanged.

Unit fixture: pause an earlier write at close, queue encrypted and stale
plaintext saves and a recovery read on the same path, and complete a
different-path save before releasing the paused writer. Require ordered
completion, refusal of stale plaintext, exact encrypted output, purged
recovery, correct final saved hash and successful subsequent encrypted
save. CI pending.

This is a worker-local serialization mechanism, not a filesystem lock,
a distributed transaction, or proof against arbitrary native/external
writes. No policy to unseal, authorize an encrypted replacement, or
recover from failed host writes has been introduced. Saved-hash update
remains best-effort. A latched path may conservatively refuse a legitimate
plaintext replacement until trusted unseal exists. The installed-browser
coordination scenario and external encrypted-file freshness on ordinary
host writes are not qualified here. Production remains disabled.


## Phase 8i.8 — installed-browser concurrent save coordination

PR #48 merged as caa702f154eae61d0f435586974e0a9934ba4f86 after CI
48691106292: 18 fresh passes, zero failures, four behavioral assertions
red on base and green on head.

Add a standalone Chromium coordination rig, independent of historical
Git objects. Enable the three experimental flags only in a copied
extension in a disposable profile. Reuse the previously qualified
exact-name download overwrite probe. A test-only barrier pauses the
first same-path save immediately before the real downloads writer,
and records arrival of subsequent real worker requests. Other tabs
submit encrypted and stale plaintext saves and a recovery read.
A different path must complete its save while the first writer is
paused. Release the first write; require encrypted output byte-for-byte,
refusal of stale plaintext, absent recovery, and the ordered saved hash.
Use genuine AES-GCM ciphertext over synthetic content. No mocked
writer or success response. Register in quick CI and release sweep.
Qualification pending.

Scope remains a disposable browser's download-backed host path, not
external filesystem locking, the packaged editor's encryption UI,
native picker or all file-grant doors. Next: qualify the coordinated
write path against an externally encrypted existing file before
allowing a plaintext replacement; define trusted unseal lifecycle.
Browser-origin recovery cleanup and memory/production gates remain.


## Phase 8i.9 — independent destination observation before host save

PR #49 merged as 53b6682753bf2960870ab80d0b6710ea7f018774 after CI
48834309413: seven fresh passes, zero failures; installed-browser
coordination including durable hash readback took 3.5s.

When all three experimental gates are enabled, inspect the existing
resolved sender file inside the worker's per-path write queue before
preparing the outgoing save. External encrypted evidence establishes
the durable seal and purges old recovery before any plaintext writer
can open. Unknown/unavailable evidence refuses the save, preserving
existing file and checkpoint. Plain evidence is not authority to
clear a latch. Outgoing encrypted writes retain their existing
pre-write seal requirement. Normal production behavior is unchanged.

Extend the standalone actual Chromium coordination rig: seed recovery
for the independent document, change disk externally while its tab
remains open, and attempt a save with its retained host handle. Verify
unknown file refusal and preserved previous recovery; externally
encrypted file refusal, exact unchanged encrypted bytes, and durable
seal/head absence via a read-only IDB query BEFORE another recovery
request can itself observe the encryption. CI pending.

This guards host-mediated writes only at the observation boundary;
an external process can still modify the file after observation.
No global filesystem transaction, full envelope validation, trusted
unseal, or native-save policy is implemented. Unknown and noncanonical
existing files conservatively refuse saves, even encrypted replacement.
Production remains disabled.


## Phase 8i.10 — stable denial epoch and trusted unseal design

PR #50 merged as 5c2010495008619a2105f2606b47e6675458c9e5 after CI
48835192755 (17 fresh passes, zero failures; actual browser rig 3.6s,
unknown-state save refusal red on base and green on head).

A versioned, host-generated immutable denial epoch is recorded together
with the initial atomic purge. Repeated positive observations of a
completed versioned seal do not rotate its epoch or empty generation,
rescan recovery ranges, or rewrite the latch. The encrypted save hash
update still records the actual completed write, but shares the same
idempotent seal helper. Old unversioned latches are upgraded with an
atomic re-purge and their original denial time retained. All recovery
writers must continue checking the latch in their mutation transaction.
No new page-callable operation or authorization grant is introduced.
Unit test counts 100 observations, requiring zero additional purge
mutations or range scans, and checks legacy migration and refusal.
CI pending. This measures logical storage operations, not elapsed
time or browser physical I/O. Do not downgrade the host to a version
that does not honor the latch.

### Trusted transition to plaintext (proposed policy)

A durable latch is a denial, not proof of ownership or a permission
to decrypt. A historical client has no generation-bound authorization
on its legacy set/put operations. Merely deleting the latch would let
a stale editor begin a fresh legacy write and resurrect pre-seal data.
Closing currently known tabs is not a sufficient fence, and an encrypted
file can be opened outside the extension. Do not implement a page
unseal RPC or clear the old path's latch.

Default transition: an explicit trusted extension-owned user action
may authorize a decrypted **new document identity at a new destination**.
The old path and denial epoch remain sealed permanently. This is an
availability/security tradeoff, not an existing user-approved policy.
Before implementation, establish the following acceptance criteria:

- R.UNSEAL.AUTHORITY: trusted host UI with explicit user intent and
  authenticated decryption; no page assertion, prefix, pathname,
  stale session or seal epoch alone authorizes plaintext export.
- R.UNSEAL.BINDING: bind one-use short-lived approval to independently
  verified source file content, source denial epoch, destination and
  fresh document ID. A changed source invalidates the approval.
- R.UNSEAL.DESTINATION: create a new file without overwriting any
  existing destination, including aliases; never carry recovery,
  version history or member keys implicitly to the new identity.
- R.UNSEAL.FAILURE: cancellation, worker restart, invalid approval,
  failed file creation or unavailable source leaves old file and latch
  unchanged. No automatic native fallback.
- R.UNSEAL.COMPAT: older clients remain denied at the original path;
  qualify historical origin recovery separately. In-place reactivation
  is deferred until every permitted client can prove fresh authorization
  and the host can exclude stale/legacy sessions.
- R.UNSEAL.AUDIT: record outcome and source/destination identifiers
  without plaintext, credentials or key material.

Next slice: review actual trusted save-as and decryption lifecycle
against these criteria; implement a disposable host-controlled new-copy
qualification, not a latch deletion. Browser-origin cleanup and peak
memory/activation remain separate. The new stable epoch is a prerequisite,
not a completed trusted export or authorization mechanism. Production
incremental recovery remains disabled.


## Phase 8i.11 — distinguish destination approval from trusted export

PR #51 merged as 361bfaa1bc123fb921f35ddd65f0c7184f9dd632 after CI
48856886269: 19 fresh checks, zero failures, five regression rows
red on base and green on head. One hundred repeated encrypted
observations caused zero redundant purge mutations or range scans.

Review: saveas.js and saveas-window.js obtain the person's chosen
destination, but the source page supplies the eventual bytes.
Ordinary copy tokens may be reused; share tokens are consumed after
write. The picker can intentionally replace an existing file and
does not authenticate decryption or bind approval to the content
or a fresh identity. Kernel saveFile(copy) preserves the docId and
the original editor handle; writeDocumentCopy delegates projection
to its caller. Password decryption is presently in kernel/save.ts
and runs in the document context, not a trusted extension UI.
Therefore none of these existing paths constitutes R.UNSEAL.AUTHORITY.

With all three experimental gates active, refuse legacy copy/share
token issuance for sealed or inconclusive sources. Return cancellation
on an issuance denial so the existing page bridge does not treat
it as a request for a native picker. Recheck source evidence and
durable seal under the worker's source-path queue before a token
write; invalidate the token on denial. The old source partition
remains sealed. Ordinary allowed plaintext source behavior and
production defaults remain unchanged. Unit tests exercise source
policy, stale token refusal and ordinary export compatibility.
CI pending.

This is a deliberately conservative restriction on the extension's
ordinary Save As route, including encrypted copies from sealed sources,
until an explicit trusted export workflow exists. It does not enforce
a policy on arbitrary native downloads, backups, other destination
handles or aliases, or page code outside the extension. The source
check is not destination authorization. It does not create a fresh
document, authenticate a password, or clear a latch. File System Access
getFileHandle(create:true) is not atomic exclusive creation; the trusted
new-copy design still requires an appropriate no-overwrite primitive.
Next: qualify this boundary, review browser-origin storage cleanup
and determine the trusted host export implementation; no activation
before lifecycle, memory and endurance gates are met.


## Phase 8i.12 — negotiated recovery authority and origin cleanup

PR #52 merged as 76166265b4d567e5c6388f355a4299d8ae71b4ca after CI
48861193248: 17 fresh passes, zero failures; five regression rows red
on base and green on head.

For explicitly negotiated delta hosts, recovery reads now consult host
status and return only a matching host snapshot. Absent, mismatched,
unanswered and inconclusive host states no longer fall back to shared
browser-origin recovery. An explicit sealed status triggers scoped
best-effort cleanup in the current and legacy browser-origin databases,
using primary-key deletion and version docId key cursors. The same
cleanup runs on a sealed checkpoint status or a sealed transfer result
confirmed by a fresh host status. Open existing databases only; no
migration, new schema or deserialization of snapshot bodies for purge.
Unknown/unavailable responses do not authorize deletion.
Non-negotiated host behavior remains unchanged.

Fake IndexedDB acceptance: seed target and unrelated recovery/version
rows in both databases; exercise absent, mismatched, failed, unknown
and timed-out host states; require no origin body reads or purge.
Confirm seal, require two key cursors and scoped cleanup; repeat via
checkpoint status. CI pending.

This is cooperative client cleanup in the current document origin,
not proof of physical erasure, durable cross-origin enforcement,
historical-shell cleanup or protection against other tabs rewriting
browser-origin rows. Independent addVersion/list/readVersion still
require host authorization guards; a concurrent seal can occur after
a positive status. The host cannot erase arbitrary page-origin
databases directly. Next: guard version history in the current client
and qualify storage cleanup in actual Chromium. Trusted export remains
unimplemented. Production activation remains blocked by lifecycle,
memory and endurance gates.


## Phase 8i.13 — negotiated version-history authorization

PR #53 merged as 998f7bf3d8e2dbebf89e3af282073d0bddf8499d after CI
48862756354: 53 fresh passes, zero failures, ten regression rows
red on base and green on head. Full release sweep outstanding.

Independent version capture, full listing, summary listing and
selected-version reads now require positive negotiated host status
before accessing local version storage. Recheck host status after
asynchronous version operations, withholding read results on denial.
A paired delta checkpoint also rechecks before and after its local
version insertion. An explicitly observed seal invalidates the cached
delta base and invokes the existing scoped key-only origin purge.
Unknown or unanswered status does not authorize deletion. No positive
authorization is cached across operations; unnegotiated hosts keep
local-seal behavior. Test measures zero version capture, body reads
and inserts on inconclusive or sealed status, preservation on unknown,
suppression when a seal is observed after a read, and scoped purge in
both current and legacy databases. CI pending.

This is cooperative current-client authorization, not an atomic
transaction across extension and browser-origin storage. A seal can
occur after a positive check; an inconclusive post-write check cannot
prove the version was authorized throughout insertion and does not
delete the existing history. Frozen clients, other origins and native
save paths remain outside enforcement. Next: real Chromium cleanup
qualification, followed by residual lifecycle review and peak memory
measurement. Trusted export remains unimplemented; production
incremental recovery stays disabled.


### Phase 8i.13 qualification follow-up

CI 48864347484 at 68bd5250b781b4b153a57a5a80adc068b68a7379
passed 22 head checks with zero failures. The quick-check budget
prevented test-autosave.ts regression replay on base (not waived);
229 release checks remain. Keep PR #54 draft pending qualification
of the focused test.

Added test-recovery-origin-browser.mjs using the actual autosave
module, extension transport and Chromium page-origin IndexedDB in
a disposable local-file profile. It seeds current and legacy scoped
history and unrelated rows, checks authorized reads, refuses unknown
disk state without materializing another version or deleting history,
then replaces the synthetic file with a genuine encrypted envelope.
Independent addVersion must detect the seal and purge both origin
databases before any other recovery call. Require unrelated rows to
survive and the durable host latch to remain after a later plaintext
observation. Register the focused test in quick CI and full sweep.
This is not a packaged-editor or frozen-client test; no production
activation or cross-origin erasure claim. Requalification pending.


## Phase 8i.14 — qualification closure and return to transport memory

PR #54 merged as 94cacb61db0e72ce82497481abd1ba848bd4cb22 after CI
48902820543 (five fresh and 19 cached passes, zero failures; one
browser and seven autosave regression rows red on base, none waived
or not run). Real installed Chromium origin rig took 4.7s. Current
client cooperative origin recovery/version authorization is qualified.

Residual security lifecycle remains open: trusted fresh-document
export requires a host-owned decryption/authorization flow and true
exclusive destination creation; no latch deletion or ordinary Save As
substitute. Frozen shells can still write their own browser-origin
storage; other origins, native saves, prefix classification coverage,
external filesystem races and alias handling remain outside the proven
boundary. Do not treat the current experimental system as complete
enforcement. Keep production delta advertisement disabled. Full release
sweep and large endurance qualification remain outstanding. Resume
performance improvements independently of those activation gates.

### Phase 9a — relay native base64 conversion

The installed extension 141 MB synthetic fixture previously reached
2411 MiB process-tree peak, above the 1500 MiB target. The old relay
codec converts typed arrays to intermediate binary strings before btoa,
and decodes atob strings into a new typed array. Use feature-detected
native Uint8Array.toBase64/fromBase64 in the isolated relay instead.
The standard padded base64 representation, 3 MiB chunk limit, message
schema, persisted values, refusal policy and older-browser fallback
are unchanged. No capability or security decision is moved into relay.

Regression compares exact full-chunk bytes including nonzero buffer
offset, empty and padded small values, and explicitly disabled native
support. Counters require zero old btoa/atob binary-string characters
in the native 3 MiB round trip instead of two 3 MiB intermediates;
this is logical JS conversion work, not measured native memory or RSS.
CI pending. Next qualify and measure the actual installed-extension
141 MB fixture with comparable old/new runs; isolate restore and
transfer peaks before choosing the next allocation reduction.


### Phase 9a qualification follow-up

CI 48903240487 at dad7be4db3de0d6183f4167d300cf095b37f7a52
passed 17 head checks but failed the red-on-base gate: the codec
test's native-feature condition did not distinguish the old relay
in the CI runtime. No waiver. Use a deterministic Buffer-backed
typed-array feature stand-in in the Node VM rig to verify dispatch
and exact wire bytes on every runtime; this is not evidence of native
allocation behavior.

Add test-recovery-codec-benchmark.mjs for real native Chromium
qualification and matched large-fixture performance measurement.
Run separate child processes and fresh browser profiles; disable
the native typed-array methods only in the disposable fallback
relay, and make old btoa/atob calls fail in the native fixture.
Both variants must commit an initial and incremental checkpoint
and restore the exact document in a newly opened page. Report
initial capture/transfer, incremental capture/transfer and restore
elapsed time and independently sampled process-tree RSS peaks
(100 ms sampler; includes child/browser processes, not unique
physical memory, and may miss short-lived peaks). Neither variant
changes production settings or the recovery wire format.
Register the 141 MB A/B run for initial quick-CI qualification,
then move the slow comparison to the full tier after evidence is
collected. The check reporter exposes bounded validated metrics.
Do not claim a memory improvement until actual measurements.
Exact-head requalification pending.


## Phase 9a — qualified native relay codec

PR #55 merged as 08362cdd376263169fd5f043a330f397e7667802 after
CI 48905293536: seven fresh and twelve cached passes, zero failures.
Feature-present dispatch regression red on base (cached); actual
native/fallback installed Chromium A/B both passed exact restore.
The 26.5s benchmark's red replay was not run due to quick-CI
budget (58s estimated), not waived. The unit regression establishes
the changed behavior. Move the qualified slow A/B rig to full tier.

| Phase | Fallback time | Native time | Fallback peak MiB | Native peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Initial | 6219 ms | 5090 ms | 2071 | 1772 |
| Incremental | 844 ms | 726 ms | 1697 | 1849 |
| Restore | 4924 ms | 4654 ms | 2093 | 2149 |

Both variants staged 141000052 bytes initially and 5995513 bytes
on the incremental edit, restoring exactly 140996053 bytes.
Initial phase peak decreased 299 MiB in this single sampled A/B.
Incremental and restore peaks increased, so this does not establish
a repeatable improvement in overall peak memory. Restore is the
largest measured native phase; the 1500 MiB target is not met.

## Phase 9b — transfer the completed recovery buffer

The isolated relay currently assembles a full Uint8Array and posts
it to the page world using ordinary structured clone. Instead,
transfer its owned ArrayBuffer in the existing response. This
applies only to successful store.get with a newly allocated byte
buffer; absence and refusal responses stay unchanged. No protocol,
schema, stored value, path, seal or authorization changes. The relay
does not reuse the buffer after posting. A full 140996053-byte
restore avoids one logical whole-buffer copy (~134.5 MiB); this
does not guarantee an equivalent RSS reduction.

Regression checks actual structuredClone detachment for inline and
chunked reads, exact bytes and existing denial behavior. Extend
the focused real Chromium origin rig with a disposable relay observer
which calls the actual postMessage and checks sender-side detachment;
it does not replace the transfer list or simulate browser behavior.
CI pending. Next: qualify actual cross-world transfer and measure a
matched clone/transfer A/B on the large fixture. Consider direct decode
into the preallocated output only if phase measurements warrant it.

Production incremental recovery stays disabled. Remaining trusted
export, historical origin enforcement and full lifecycle/endurance
gates are unchanged.


## Phase 9b — qualified ownership transfer

PR #56 merged as dc13dd4683b01cdaeb0ee2c3741ee21767f6a05f after
CI 48915747386: 17 fresh passes, zero failures; both structuredClone
and actual Chromium isolated-world detachment regressions red on base
and green on head, no waivers or skipped replays. Real origin rig
2.2s; seven release checks outstanding. The logical copy eliminated
is 140996053 bytes (~134.5 MiB) on the earlier large fixture.
No corresponding RSS improvement has yet been demonstrated.

### Phase 9c — matched restore ownership A/B

Reuse the qualified large codec benchmark with a separate ownership
comparison entry point. Both modes use the same real native codecs,
current host and 141 MB fixture; only the disposable clone variant
reverts the postMessage transfer list. Run each in a fresh child
process/browser profile. Require the initial and incremental commits,
unchanged logical byte accounting and exact restoration. Report
sampled process-tree RSS peaks and times for initial, incremental and
restore phases, plus page-side retrieval, UTF-8 decode, outer snapshot
JSON parse and inner document JSON parse durations. The stage timings
do not independently measure RSS, and the restore peak includes
validation. Measurements are sampled and not unique physical memory.

Register the new ownership comparison for an initial large quick-CI
qualification, then move to full tier after evidence. Retain the
previous native/fallback comparison in full tier. No application or
extension production code changes in this slice. Qualification and
measurements pending. Use the results to decide whether direct
decode into the output buffer or a larger restore-pipeline redesign
is warranted; do not assume a 134.5 MiB RSS improvement.
Production delta activation remains disabled, with the remaining
security lifecycle and endurance gates unchanged.


## Phase 9c — matched ownership comparison qualified

PR #57 merged as 75f412991842aaca88d0dd7584618cfe521134c8 after
CI 48916048062: seven fresh checks, zero failures; test/report-only
change, no applicable red-on-base source regression. Ownership
behavior was already proven red-on-base in #56. Benchmark 22.8s;
four release checks outstanding. Move to full tier.

| Phase | Clone time | Transfer time | Clone peak MiB | Transfer peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Initial | 5168 ms | 4939 ms | 1805 | 1710 |
| Incremental | 675 ms | 731 ms | 1854 | 1657 |
| Restore | 4048 ms | 3742 ms | 2192 | 1924 |

Both restored exactly 140996053 bytes. Transfer restore stages:
3394.9 ms retrieval, 77.8 ms UTF-8 decode, 128.8 ms outer JSON
parse, 67.8 ms inner parse. Restore peak fell 268 MiB (12.2%) in
this single matched sampled run; target remains 1500 MiB. Retrieval
dominates restore latency; the stage timings do not isolate RSS.

## Phase 9d — direct decode into final recovery buffer

For chunked reads, feature-detect Uint8Array.setFromBase64 on the
destination view and decode each chunk directly into the existing
output buffer. Avoid a temporary decoded byte array and subsequent
copy for each chunk. Keep the allocating decoder on older browsers.
Reject oversized/nonstring chunk input, partial consumption or
destination overflow, and incomplete assembled lengths. Existing
mid-read replacement retry, seal refusal, ownership transfer,
wire format and persisted values remain unchanged. No new capability.
Inline reads keep their existing decoder.

The expected avoided decoded-array allocation volume for the large
chunked restore is approximately 141 MB over the complete read, not
a simultaneous 141 MB peak reduction. Unit regression exercises
deterministic feature dispatch, exact padded bytes, full-size chunk,
fallback and short/overflow responses. Actual Chromium origin rig
uses a 3.2 MB fixture and observes native writes and sender detachment,
requiring every restored byte to be decoded directly and exact
restored asset content. CI pending. Next measure direct vs allocating
decode in a matched large fixture after behavioral qualification.
Production incremental recovery remains disabled; trusted export,
historical-origin enforcement, full release and endurance gates
remain unresolved.


## Phase 9d — direct decode qualification

PR #58 merged as 05a5ea0f16f562136d15f41959d8d1a4f83ce813 after
CI 48916333716: 17 fresh checks, zero failures; two unit and one
actual Chromium regression row red on base, green on head, no
waived or skipped replay. Browser origin rig 3.2s. Eight release
checks outstanding. Native direct chunk writes, exact restoration,
incomplete assembly rejection and older-browser fallback qualified.
No new RSS measurement yet.

## Phase 9e — matched direct decode A/B

Extend the qualified comparison harness with a separate decode
entry point. Both modes use native encoding, buffer ownership
transfer and the same current worker and 141 MB synthetic document.
Disable only setFromBase64 in the allocating mode; in direct mode
require native setFromBase64 and reject allocating decoder calls
in this multi-chunk fixture. Keep the earlier codec and ownership
comparisons on their original allocating decode path to avoid
confounding their controls with the new optimization.

Run separate processes and profiles; require exact restored assets,
slide notes, document metadata and assembled byte length. Report
initial/incremental/restore sampled process-tree RSS and timing,
including retrieval, UTF-8 decode and both JSON parses. Register
initial large comparison in quick CI then move to full after evidence.
No application or production extension changes in this slice.
CI and measurements pending. Next: assess whether retrieval remains
the dominant bottleneck; consider worker round-trip batching or a
streaming restore architecture only with bounded memory and preserved
generation/seal checks. Current latest measured restore peak is
1924 MiB versus target below 1500 MiB. Production delta remains off;
trusted export, historical origin enforcement and release/endurance
gates remain outstanding.


## Phase 9e — qualified direct-decode comparison

PR #59 merged as 0e1fc05f8ebab14c559e4754ed696149ee8dd266 after
CI 48924322958: seven fresh checks, zero failures; measurement-only
change, behavioral regression already qualified in #58. Both modes
restored exactly 140996053 bytes. Benchmark 20.4s; five release checks
outstanding. Move to full tier.

| Phase | Allocating time | Direct time | Allocating peak MiB | Direct peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Initial | 4273 ms | 4107 ms | 1718 | 1783 |
| Incremental | 602 ms | 569 ms | 1651 | 1852 |
| Restore | 3123 ms | 3060 ms | 1925 | 1916 |

Direct retrieval took 2744 ms vs 2830 ms. Restore peak decreased
only 9 MiB in this single comparison, not evidence of a material or
repeatable RSS reduction. The target below 1500 MiB remains unmet.

## Phase 9f — bounded read pairs

Experimental host-only flag experimentalReadBatch, in addition to
experimentalRecovery, permits a two-chunk recovery read. Advertise
only on a multi-chunk recovery head with an atomic-capable adapter.
The relay follows the worker's advertisement; requests exactly two
chunks while at least two remain, then a single tail if needed.
Each pair resolves both logical refs from one manifest and transaction,
checking the existing durable seal, browser-stamped partition and
generation. Member keys, unnegotiated reads, and non-atomic adapters
are not eligible. Each chunk is individually bounded to 3 MiB decoded
and 4 MiB encoded; response maximum is two such encoded strings.
The existing replacement retry and final assembly size check remain.
No production flag is enabled.

Acceptance: five committed chunks require three chunk messages instead
of five, with exact restored bytes; reject wrong partition, subframe,
out-of-range and excess count, member key, stale generation and seal.
Test logical ref reuse in committed order and legacy read compatibility.
The installed Chromium origin fixture checks actual reduced chunk
messages, native direct decode, exact content and transfer detachment.
CI pending. A pair doubles the maximum per-response payload relative
to one chunk; lower round-trip count is not necessarily lower RSS.
A sealed or replaced generation cannot authorize a subsequent pair,
but already returned bytes cannot be revoked, and this is not an
atomic transaction spanning the entire restore or independent file
observation. Next measure single versus paired retrieval on the
large fixture before deciding whether to keep this experimental path.
Production delta activation and security lifecycle/endurance gates
remain outstanding.


## Phase 9f — bounded read pair qualification

PR #60 merged as 187aa7bdcbb713ba4d80d92308a1018d82bed23f after
CI 48924772915: 20 fresh checks, zero failures; five unit and one
installed Chromium regression row red on base, green on head, no
waived or skipped replay. Browser origin rig 2.5s. Nine release
checks outstanding. Experimental pairs reduce worker messages while
preserving exact content, committed generation and partition checks.
No new RSS measurement yet.

## Phase 9g — matched single/paired retrieval A/B

Reuse the large benchmark with independently tiered single and
paired modes. Both use the same native direct decoder, transferred
response buffer, current worker, file observation and 141 MB fixture.
Only the paired worker opts into experimentalReadBatch. Run fresh
child processes/profiles and preserve previous comparison controls.
Observe actual runtime message responses in the disposable isolated
relay, retaining counts only. Assert single mode sends one request
per chunk; paired mode sends ceil(chunks/2) with floor(chunks/2)
pairs and exact restored bytes. Report sampled phase RSS, stage
timings and actual worker message/chunk counts through bounded CI
reporter. The observer adds small identical measurement overhead
to both modes; RSS is sampled, includes process tree, and is not
unique physical memory.

Register initial large comparison in quick CI; move to full tier
after evidence. No production code or capability activation in this
slice. CI and measurements pending. Retain the experimental batching
path only if the latency/memory tradeoff warrants it. Latest measured
restore peak 1916 MiB, target below 1500 MiB. If paired reads do not
materially improve the remaining peak, investigate streamed restore
or alternative host transport with bounded memory and unchanged
generation/seal semantics. Security lifecycle, full release and
1000-edit endurance gates remain unresolved.


## Phase 9g — qualified paired retrieval comparison

PR #61 merged as 8f6dbf69561fe81d033b733a3fd2126489af389a after
CI 48926287840: seven fresh passes, zero failures. Test/report-only
change, behavioral regressions already qualified in #60. Large
benchmark 22.9s; six release checks outstanding. Move to full tier.

| Metric | Single | Paired |
| --- | ---: | ---: |
| Actual chunk requests | 278 | 139 |
| Retrieval | 3202 ms | 2916 ms |
| Restore | 3593 ms | 3304 ms |
| Restore peak | 1931 MiB | 1925 MiB |

Both restored exactly 140996053 bytes. Retain the optional,
disabled-by-default paired path for its lower round-trip count
and observed latency benefit. No material RSS reduction or
repeatability demonstrated. Do not increase the response batch size
to chase the peak-memory target.

## Phase 9h — pure streaming canonical envelope decoder

Introduce a pure, one-shot incremental decoder for the existing
canonical planner Snapshot envelope (ordered docId, at, title,
json). Consume bounded UTF-8 chunks with fatal decoding and handle
split multibyte sequences, JSON escapes and closing delimiter.
Bound incoming chunk size, aggregate bytes, chunk count and header.
Reject unsupported noncanonical headers and malformed bodies;
never return partial snapshots. Preserve exact Snapshot.json
content for current restore callers, without full-wire buffer
assembly or a full outer JSON.parse. The inner JSON string still
must be joined and later parsed; retained decoded pieces and joined
string can transiently coexist. No RSS improvement claimed.

Tests compare the canonical planner with ordinary JSON.parse,
exercise all byte split positions, one-byte fragments, malformed
envelopes/UTF-8, limits and one-shot behavior. Instrument largest
JSON.parse input on a multi-megabyte fixture. CI pending. This is
pure decoding, not production integration or new authorization.
Next add separately negotiated recovery-only bounded read operations
whose worker checks sender partition, seal and exact pinned
generation for every chunk or pair. Require sizes and total bytes
to match the host manifest, final status/identity checks, and discard
all partial results on change, timeout, refusal or cancellation.
Never fall back to shared-origin storage. Any compatibility retry
for unsupported legacy envelopes must be separately authorized
against the same host generation; malformed streams must fail
closed. No page-controlled path or member-key access. Then measure
matched streaming and assembled restoration in actual Chromium.

Production incremental recovery remains disabled. Latest measured
paired restore peak 1925 MiB versus target below 1500 MiB; trusted
export, historical-origin enforcement, full release and 1000-edit
endurance gates remain outstanding.


## Phase 9h — canonical decoder qualification

PR #62 merged as dc4c6d798c2f0386164af6f023443552251776e1 after
CI 48927109951: 15 fresh checks, zero failures; canonical planner
equivalence regression red on base and green on head, no waived or
skipped replay. Pure decoder rig 0.4s; six release checks outstanding.

## Phase 9i — generation-pinned part reads

Introduce store.recovery.readPart with only generation and index
in the request. Worker requires all four experimental flags:
recovery, stream read, independent file observation and host write
coordination. Require atomic adapter, browser-stamped top-frame path,
independent file-state observation for each request, durable seal
check, exact current generation, and one committed ref of bounded
size. Legacy values without refs are unsupported. No new partition
or name selector, no staged ref reads. Recheck lengths and identity
at relay and kernel; decode and transfer one fresh bounded byte
buffer, without assembling a full value. Separate page capability
recovery-stream-read-v1 in addition to recovery-delta-v1, neither
advertised in production. A failed request returns no bytes.

Unit fixture exercises flags, partition/frame isolation, exact part,
index and extra fields, unknown state without purge, generation
replacement and reordered refs, external encryption and durable
seal. Installed Chromium origin fixture opts in only in its
disposable copy and checks negotiated part read, wrong expected
length refusal, unknown external file and sealed generation refusal.
CI pending. No change to active autosave restore path yet.

Next implement a one-shot streaming restore orchestrator: acquire
positive status, validate nonempty bounded sizes and generation,
read sequentially with the pinned generation and expected length,
check cancellation/local seal/store identity across awaits, discard
partial decoder on every failure, and verify a final positive status
with matching generation/sizes before returning the complete
snapshot with matching docId. Refusal or malformed stream never
authorizes origin fallback. Compatibility for legacy values needs
an independently authorized policy; do not silently downgrade.
Then qualify in real Chromium and compare 141 MB assembled and
streamed restoration. Per-part independent disk probes add overhead;
measure before considering any bounded batching of streamed reads.

Cooperative client and worker checks cannot revoke previously
returned bytes or exclude external filesystem mutation between
probe and read. This is not a cryptographic integrity proof of
storage contents or cross-context atomicity. No production activation,
new measured RSS improvement, or resolution of historical origin,
trusted export, full release or endurance gates.


## Phase 9i — pinned part read qualification

PR #63 merged as d96e65e97c1007f9f2ec49624d6166d8cae1378e after
CI 48928464124: 33 fresh checks, zero failures; 11 unit and one
installed Chromium regression row red on base and green on head.
No waived or skipped replay. Origin rig 1.9s; 283 release checks
outstanding in this affected run.

## Phase 9j — one-shot streaming restore orchestration

Connect the separately negotiated reader and canonical decoder in
restoreRecoveryStream. Acquire positive initial host status; require
a valid pinned generation and bounded nonempty manifest before
reading body bytes. Request one part at a time by index and expected
length. Check caller cancellation (including local seal, capability
and store identity when integrated) before and after asynchronous
boundaries. Any part failure, timeout, invalid length or malformed
envelope refuses the stream; never return partial contents. Obtain
a final positive host status matching generation and every size
before joining the inner JSON string, then require matching docId.
Absent host data returns absent; legacy manifest is unsupported.
No compatibility or shared-origin retry. The inner document JSON
is still parsed by the eventual restore caller, as in the existing
Snapshot API. No active autosave integration in this slice.

Unit tests assert exact snapshot equivalence, one outstanding read,
pinned request sequence and final status. Exercise cancellation at
initial/part/final awaits, refusal, malformed UTF-8, incorrect size,
generation change, absent/legacy/oversize manifest and mismatched
document identity. Actual Chromium origin rig directly invokes the
orchestrator with the negotiated transport, checks exact asset and
two status probes, and refuses unknown external state. CI pending.

Next integrate only under the separate negotiated capability in
autosave.getRecovery; supply local seal/store/capability and
invalidation checks, preserve confirmed-seal scoped purge and
explicitly resolve the policy for legacy manifests without an
unauthorized fallback. Qualify the complete current-client path
with external encryption and replacement interleavings. Then
measure large assembled versus streamed restore in actual Chromium.
The existing host cannot revoke returned bytes or atomically lock
the external file for the entire restore; cancellation is cooperative
and does not interrupt an outstanding request. This is not proof
of cryptographic storage integrity. No measured RSS reduction,
production activation, historical-origin enforcement, trusted export,
full release or endurance closure.


## Phase 9j — streaming orchestration qualified

PR #64 merged as b0f5e9e698cbf0db4a4d6b0cc3cd783391f51f3e after
CI 48929058166: 16 fresh checks, zero failures; unit and installed
Chromium orchestration regressions red on base, green on head.
No skipped or waived replay. Unit rig 0.2s, origin rig 2.0s;
six release checks outstanding.

## Phase 9k — negotiated autosave integration

Select streaming restoration in autosave.getRecovery only when
both the existing negotiated delta transport and separately
negotiated streaming reader are present. Preserve the current
assembled behavior when streaming was not negotiated at entry.
Once a stream is selected, cancellation checks include the local
body seal, recovery invalidation epoch, exact store instance and
continued capability advertisement. Recheck after the orchestrator
returns before accepting a snapshot or acting on a host seal.
On explicit host seal, invalidate the delta base and perform existing
scoped origin cleanup; on other failure return null without purging.
Never downgrade a selected streaming attempt to an assembled host
read or shared-origin recovery. Noncanonical legacy manifests are
refused in this experiment; do not enable the streaming capability
for production until compatibility is resolved.

Unit rig exercises selection, exact restore, no assembled fallback,
unknown file, capability loss, store change, local seal, final
generation change, unsupported manifest, and final/part seal. Verify
origin rows remain on inconclusive failures and confirmed seal
purges only the requested document. Actual Chromium regression
observes page requests from autosave.getRecovery, requires more
than one readPart and two status probes, no store.get, exact asset.
The prior assembled transport regression explicitly uses getJSON
to keep that test independent of streaming selection. CI pending.

Next qualify this integration and add the matched large assembled
versus streamed benchmark. Keep file observation and coordination
enabled for both variants and count actual part/status requests;
report end-to-end autosave retrieval and parse stages, peak RSS
and exact restore. A selected stream's unsupported legacy manifest
does not imply the data is lost; it is not offered by this experimental
reader. Production compatibility policy remains outstanding.
No measured new RSS reduction, production activation, trusted export,
historical-origin enforcement, full release or endurance closure.


## Phase 9k — autosave integration qualified

PR #65 merged as 4d8ad0025e62591fa3f6f62bb8de6a987866a338 after
CI 48930430173: 50 fresh checks, zero failures; eleven unit and one
installed Chromium regression rows red on base, green on head, no
waived or skipped replay. Autosave rig 7.5s, origin rig 3.0s;
202 release checks outstanding. No production activation.

## Phase 9l — matched large autosave streaming benchmark

Compare assembled and streamed autosave.getRecovery in fresh
Chromium processes/profiles using the same 141 MB synthetic deck,
native direct decoder, response ownership transfer, current worker,
file observation and host write coordination. Only the streamed
variant enables the host flag and advertises the separate stream
capability; both leave optional paired reads disabled. Use the
existing planner and committed initial/incremental fixtures.
Measure the entire restore including exact document and asset
validation, page-side autosave retrieval time (including envelope
decode and status probes) and inner JSON parse time. Do not report
separate decode/outer parse times as zero; they are included in
autosave time. Count actual page protocol request types and
successful response byte lengths, retaining only metadata and
counters, not additional body copies. Require both modes to
restore exactly the committed wire byte count, identity, title,
every asset and slide. Require assembled mode one full-buffer
response and one status probe, streamed mode multiple bounded
responses <= 3 MiB, two status probes and no store.get. Earlier
benchmarks retain their codec/batching controls. Register the
initial large run in affected CI then move to full tier.

CI and measurements pending. Per-part observation and additional
page messages can increase latency; sampled process-tree RSS
includes validation and is not unique physical memory. Both
variants use their actual authorization paths, which are not
identical: streaming checks generation and independent file
state per part and final status. No production changes in this
slice. Next compare peak memory against 1500 MiB, assess latency,
and identify whether streaming still retains large intermediate
strings or whether the write side dominates. Continue legacy
compatibility, lifecycle and 1000-edit endurance qualification.
Production incremental recovery remains disabled.


## Phase 9l — large integrated streaming benchmark qualified

PR #66 merged as f5684d7d44d544b2a7b76fed316c04abc0bd2cb2 after
CI 48975597250: seven fresh checks, zero failures, 20.1s benchmark;
seven release checks outstanding. Test/report-only change; behavioral
regression already proven in #65.

| Metric | Assembled | Streamed |
| --- | ---: | ---: |
| Restore peak MiB | 1927 | 1812 |
| Restore time ms | 2982 | 3550 |
| Autosave retrieval ms | 2844 | 3395 |
| Maximum page response bytes | 140996053 | 1048576 |
| Initial write peak MiB | 1778 | 1777 |
| Incremental write peak MiB | 1861 | 1860 |

Both restored exactly 140996053 bytes; streamed used 278 bounded
part reads, two status probes, no full get. Single matched run shows
115 MiB (6.0%) lower restore peak, 19.1% slower restore. Not a
repeatability claim. Retain streaming experimental; move benchmark
to full tier. All three phases exceed 1500 MiB. Shift to write-side
allocation reduction before further restore micro-optimizations.

## Phase 9m — deferred recovery chunk encoding

The experimental delta checkpoint now captures immutable escaped
text slices synchronously and obtains exact UTF-8 lengths using one
reusable <=3 MiB encodeInto scratch buffer, released before transfer.
Do not retain all encoded fresh chunk arrays. After begin accepts
the manifest, encode one captured slice per sequential stage, after
the existing cancellation check; reject any length discrepancy.
Keep eager planner mode for reference tests and matched benchmark.
The existing wire bytes, ref ordering, generation and asset-reuse
semantics remain unchanged. Capture still precedes asynchronous
staging; later doc edits cannot change staged bytes. Tests compare
manifests and captured bytes including Unicode/escapes, verify no
retained encoded arrays in deferred plan, stage-time encoding,
reuse and cancellation before encoding next part. Existing real
Chromium autosave qualification also exercises the deferred path.

Deferred mode retains escaped strings (potentially large), and
performs encoding twice, once for sizing and once for staging;
actual peak RSS and latency may not improve. No measured savings
claimed. Next qualify and perform matched eager/deferred initial
and incremental write A/B in installed Chromium with same fixture,
checking exact restore, stage counts and peak process-tree RSS.
Production delta and streaming capabilities remain disabled.
Legacy streaming compatibility, full release, historical-origin
and trusted-export lifecycle, and 1000-edit endurance gates
remain outstanding.


## Phase 9m — deferred encoding qualification

PR #67 merged as bc366762a94dc1ff48b9e1636ae73b6e2b4e5583 after
CI 48977059223: 30 fresh checks, zero failures; four planner/transfer
regression rows red on base, green on head, no skipped or waived
replay. Autosave rig 9.8s, installed Chromium origin rig 2.3s;
281 checks left to release qualification in this affected run.
No new measured peak RSS improvement yet.

## Phase 9n — matched large eager/deferred write A/B

Reuse the installed Chromium benchmark and compare only the
planner's encoding mode, holding native direct relay codec,
ownership transfer, independent file observation, host write
coordination, worker, 141 MB fixture and assembled restore path
constant. Separate child processes and profiles. Measure sampled
initial and incremental write peaks, end-to-end durations,
planning and transfer durations, number of stages, maximum stage
bytes, retained encoded bytes and captured escaped UTF-16 code
units at planning completion. Require exact staged manifest lengths,
successful commit, unchanged logical incremental transfer reduction
and exact restoration of every asset and slide. The deferred
planner must retain zero encoded fresh arrays, eager must retain
the full sent byte count; deferred text code units are not a
physical heap measurement. Keep existing comparisons eager to
preserve previous controls. Report bounded validated metrics in
CI and move the slow comparison to full tier after qualification.

CI and measurements pending. This comparison isolates the planner
and transfer pipeline, not the complete autosave/version checkpoint.
Deferred mode may retain large escaped strings and may cost an extra
encoding pass, so no physical memory or latency improvement is
claimed. Current targets below 1500 MiB remain unmet in all three
phases. Select next work from measured initial and incremental write
results: if deferred mode does not improve memory, investigate
capturing unescaped asset slices or bounded escaping at stage time,
without weakening synchronous capture, wire compatibility or seal
checks. Keep production incremental recovery and streaming disabled.
Legacy compatibility, security lifecycle, full release qualification
and 1000-edit endurance remain open.


## Phase 9n — qualified eager/deferred benchmark

PR #68 merged as e6c23c67920e211b77443320805ef93e661b6578 after
CI 48977475917: seven fresh checks, zero failures, 22.3s; eight
release checks outstanding. Measurement-only change; behavioral
regression already qualified in #67.

| Metric | Eager | Deferred |
| --- | ---: | ---: |
| Initial write peak MiB | 1777 | 2204 |
| Incremental write peak MiB | 1445 | 2263 |
| Assembled restore peak MiB | 1924 | 1923 |
| Initial write ms | 4760 | 5043 |
| Incremental write ms | 680 | 667 |
| Initial planning ms | 756 | 538 |
| Initial transfer ms | 3978 | 4478 |

Both restored exactly 140996053 bytes and sent identical initial
and incremental byte counts. Deferred mode retains 141000052
escaped UTF-16 code units in the initial plan rather than encoded
arrays. Single matched sampled run does not isolate causality,
but materially worse write peaks warrant removing deferred mode
from experimental autosave selection. Retain reference mode
and full-tier benchmark for reproducibility.

## Phase 9o — bounded ASCII encoding

Restore eager encoded-chunk ownership for experimental checkpoints.
For changed printable ASCII asset values with no quote, backslash,
control or non-ASCII characters, encode bounded slices of the original
immutable string directly into final chunk buffers, adding the four
escaped quote bytes at their virtual positions. Preserve exactly
the original chunk boundaries, lengths, ref ordering and wire format.
No whole asset double-stringify in this fast path. General strings
keep the original eager escape path, including Unicode/lone surrogates.
The eager and deferred reference modes remain available; only the
experimental checkpoint selects bounded-ascii. Tests prove skipped
whole-media stringification, byte/manifest equivalence at boundary
lengths (including split closing escaped quotes), empty strings,
punctuation, Unicode fallback and generation-bound reuse across modes.
Existing installed Chromium autosave rig exercises actual checkpoints.
CI pending. No measured RSS or latency savings yet.

Next qualify and compare original eager vs bounded ASCII planner
and transfer on the same large fixture. The incremental eager result
1445 MiB in one run is below target but not yet repeatability or
endurance evidence; initial write and streamed restore remain above
1500 MiB. Continue qualification with realistic asset distributions,
including non-ASCII/escaped data, and an actual large on-disk file
rather than only a tiny shell. No production capability activation,
legacy compatibility, historical-origin/trusted-export closure,
full release or 1000-edit endurance qualification.

## Phase 9p — matched bounded ASCII write A/B (B2)

Compare the original eager planner with bounded-ascii in the same
installed Chromium fixture used by #68, in separate child processes
and profiles. Keep native direct relay decoding, ownership transfer,
host observation and write coordination, assembled restoration, fixture
size and metadata edit constant. The initial write exercises all changed
ASCII assets; the incremental write exercises unchanged asset reuse.
Record sampled process-tree peak MiB, initial/incremental write times,
planning and staging times, retained encoded bytes, staged bytes and
counts, maximum stage bytes, and exact recovery after reopening. Preserve
the eager/deferred benchmark as a separate full-tier rig.

Run: `BENTO_RECOVERY_LARGE=1 node scripts/test-recovery-bounded-ascii-benchmark.mjs`.
The new comparison is measurement-only; it does not change production
capabilities or security policy. Initial PR CI 48980469989 passed (7 fresh checks, zero failures,
9 remaining release checks; benchmark 18.6 s). A single matched sample is not proof of repeatability; mixed
escaped/Unicode media, actual large on-disk files, and 1000-edit endurance
remain separate qualification steps. Do not merge on unverified results.

Matched results (single sampled run, head afabd14):

| Metric | Eager | Bounded ASCII |
| --- | ---: | ---: |
| Initial write ms | 5338 | 3580 |
| Initial planning ms | 1341 | 354 |
| Initial transfer ms | 3940 | 3200 |
| Incremental write ms | 559 | 522 |
| Initial peak MiB | 1725 | 1814 |
| Incremental peak MiB | 1650 | 1604 |
| Assembled restore peak MiB | 1928 | 1923 |

Both staged 141000052 initial bytes and 5995513 incremental bytes,
with 278/143 stages respectively and maximum stage 1048576 bytes.
Both restored exactly 140996053 bytes. Initial write latency improved
32.9%, planning 73.6%; initial peak increased 5.2%. Retain the
experimental bounded-ascii path for latency, not as a demonstrated
memory win. No phase reached the 1500 MiB target in this run. Move the
qualified benchmark to full tier per CI runtime guidance. Next B3:
refresh upstream baseline, including upstream per-value undo changes.
