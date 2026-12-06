# Incremental crash recovery: staged rollout

## Phase 5a (this PR)
Pure payload planner and restore materializer, no persistent storage changes.
For a 141 MB synthetic deck with 135 MB in shared assets, each ordinary
checkpoint plans a new metadata manifest and zero asset writes. An asset
addition/replacement/deletion becomes a per-key delta. Existing autosave and
host paths remain unchanged. This is not a production performance improvement
until the persistence adapter is integrated.

## Phase 5b: atomic persistence and compatibility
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
