# Incremental crash recovery: staged rollout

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
